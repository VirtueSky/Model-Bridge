// GUI mode: single instance, tray, window, IPC, server supervision and the
// ownership-aware quit flow (specs desktop-shell, server-supervision).
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { Notification, app, dialog, nativeTheme, net, protocol, shell, type BrowserWindow } from 'electron';
import { createLogger, type Logger } from '@modelbridge/local-server';
import { dataPaths } from '@modelbridge/storage-local';
import { serveArtifact } from './artifact-serve.js';
import { createAppHandlers } from './handlers/app.js';
import { createDataHandlers } from './handlers/data.js';
import { createIntegrationHandlers, integrationEnvironment } from './handlers/integrations.js';
import { createUpdateHandlers } from './handlers/updates.js';
import { createUsageExportHandler } from './handlers/usage-export.js';
import { broadcast, registerIpc } from './ipc/register.js';
import { createIpcRouter } from './ipc/router.js';
import { cliShimPath, configureElectronPaths, dataDir, rendererDir, selfCliCommand } from './paths.js';
import { PrefsStore } from './prefs.js';
import { hardenSession, isTrustedUrl, registerAppProtocol, registerPrivilegedSchemes } from './security.js';
import { createContext, type Services } from './services.js';
import type { TerminalLaunch } from './terminal.js';
import { createAccountHandlers } from './handlers/accounts.js';
import { strings } from './strings.js';
import { ServerSupervisor } from './supervisor.js';
import { AppTray } from './tray.js';
import { UpdateManager } from './update-manager.js';
import { createMainWindow } from './window.js';

type ExternalChoice = 'stop' | 'keep' | 'cancel';

export interface TestHooks {
  quit(choice?: ExternalChoice): Promise<void>;
  notices: string[];
  trayTooltip(): string;
  windowVisible(): boolean;
  closeWindow(): void;
  loginItem: { openAtLogin: boolean } | null;
  serverStatus(): unknown;
  dataDir: string;
  /** Login terminals the app would have opened (never launched in e2e). */
  terminals: TerminalLaunch[];
}

export async function startGui(): Promise<void> {
  // Test-only provider endpoints (see local-server context.ts) never apply to release builds.
  if (app.isPackaged)
    for (const k of Object.keys(process.env)) if (k.startsWith('MODELBRIDGE_TEST_')) delete process.env[k];
  const e2e = process.env.MODELBRIDGE_E2E === '1' && !app.isPackaged;

  configureElectronPaths();
  registerPrivilegedSchemes();
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  const dir = dataDir();
  mkdirSync(dir, { recursive: true });
  const logger: Logger = createLogger({
    dir: dataPaths(dir).logs,
    fileName: 'desktop.log',
    stderr: !app.isPackaged,
  });
  if (process.platform === 'win32') app.setAppUserModelId('com.modelbridge.desktop');

  const prefs = new PrefsStore(dir);
  const t = () => strings(prefs.get().language);
  // e2e: CLI providers run against a sandboxed env (fake CLIs, never the developer's real logins).
  const e2eCliEnv = e2e && process.env.MODELBRIDGE_E2E_CLI_ENV ? (JSON.parse(process.env.MODELBRIDGE_E2E_CLI_ENV) as NodeJS.ProcessEnv) : null;
  const { ctx, desktop } = createContext(dir, e2eCliEnv ? { cliEnv: e2eCliEnv } : {});
  const terminals: TerminalLaunch[] = [];
  const supervisor = new ServerSupervisor({
    dataDir: dir,
    logger,
    spawnServer: () => {
      const [exe, ...prefix] = selfCliCommand();
      return spawn(exe!, [...prefix, '--data-dir', dir, 'serve'], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, MODELBRIDGE_HOME: dir },
      });
    },
  });

  let win: BrowserWindow | null = null;
  let tray: AppTray | null = null;
  let quitting = false;
  let quitInProgress: Promise<void> | null = null;
  let updates: UpdateManager | null = null;
  const notices: string[] = [];
  const hooks: TestHooks | null = e2e
    ? {
        quit: (choice) => quitApp(choice),
        notices,
        trayTooltip: () => tray?.tooltip ?? '',
        windowVisible: () => Boolean(win && !win.isDestroyed() && win.isVisible()),
        closeWindow: () => win?.close(),
        loginItem: null,
        serverStatus: () => supervisor.status,
        dataDir: dir,
        terminals,
      }
    : null;
  if (hooks) (globalThis as { __mbTest?: TestHooks }).__mbTest = hooks;

  const showWindow = () => {
    if (!win || win.isDestroyed()) {
      win = openWindow(true);
      return;
    }
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  };

  app.on('second-instance', () => showWindow());

  const notify = (title: string, body: string) => {
    notices.push(title);
    if (!e2e && Notification.isSupported()) new Notification({ title, body, icon: undefined }).show();
  };

  const applyLoginItem = () => {
    const p = prefs.get();
    if (hooks) {
      hooks.loginItem = { openAtLogin: p.launchAtLogin };
      return;
    }
    if (!app.isPackaged) return; // dev builds would register the bare electron binary
    app.setLoginItemSettings({ openAtLogin: p.launchAtLogin, args: ['--hidden'] });
  };

  const applyTheme = () => {
    nativeTheme.themeSource = prefs.get().theme;
  };

  async function askExternal(): Promise<ExternalChoice> {
    const s = t();
    const options = {
      type: 'question' as const,
      title: s.externalQuitTitle,
      message: s.externalQuitMessage,
      detail: s.externalQuitDetail,
      buttons: [s.stopServer, s.keepRunning, s.cancel],
      defaultId: 1,
      cancelId: 2,
      noLink: true,
    };
    const res =
      win && !win.isDestroyed()
        ? await dialog.showMessageBox(win, options)
        : await dialog.showMessageBox(options);
    return (['stop', 'keep', 'cancel'] as const)[res.response] ?? 'cancel';
  }

  /** Quit: stop an app-owned server gracefully; ask about an external one (spec server-supervision). */
  function quitApp(choice?: ExternalChoice): Promise<void> {
    if (quitInProgress) return quitInProgress;
    quitInProgress = (async () => {
      const st = supervisor.status;
      if (st.owner === 'external' && st.state === 'running') {
        const answer = choice ?? (await askExternal());
        if (answer === 'cancel') return;
        if (answer === 'stop') await supervisor.stop();
      } else if (st.owner === 'app' || supervisor.hasChild) {
        await supervisor.stop();
      }
      finishQuit();
    })().finally(() => {
      if (!quitting) quitInProgress = null;
    });
    return quitInProgress;
  }

  function finishQuit(): void {
    quitting = true;
    updates?.dispose();
    supervisor.dispose();
    ctx.close();
    tray?.destroy();
    logger.info('desktop app quit', { serverState: supervisor.status.state });
    app.quit();
  }

  /**
   * Windows update: confirm, stop the server (app-owned or external — the installer
   * replaces the binary it runs from), start the NSIS installer silently, then quit.
   *   /S           silent install into the existing folder
   *   --updated    waits for / closes the running app, keeps shortcuts
   *   --force-run  starts the new version when done
   */
  async function runInstaller(file: string, version: string): Promise<boolean> {
    if (quitInProgress) return false;
    const s = t();
    const st = supervisor.status;
    const serverUp = st.state !== 'stopped' || supervisor.hasChild;
    const options = {
      type: 'question' as const,
      title: s.updateInstallTitle,
      message: s.updateInstallMessage(version),
      detail: serverUp ? s.updateInstallServerDetail : s.updateInstallDetail,
      buttons: [s.updateInstallConfirm, s.cancel],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    };
    const res =
      win && !win.isDestroyed() ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options);
    if (res.response !== 0) return false;
    quitInProgress = (async () => {
      if (serverUp) await supervisor.stop();
      logger.info('starting update installer', { version });
      spawn(file, ['--updated', '/S', '--force-run'], { detached: true, stdio: 'ignore' }).unref();
      setTimeout(finishQuit, 300);
    })();
    await quitInProgress;
    return true;
  }

  function openWindow(show: boolean): BrowserWindow {
    const w = createMainWindow({ show, log: (m) => logger.warn(m) });
    w.on('close', (e) => {
      if (quitting) return;
      e.preventDefault();
      if (!prefs.get().backgroundMode) {
        void quitApp();
        return;
      }
      w.hide();
      if (!prefs.get().firstCloseNoticeShown) {
        notify(t().firstCloseTitle, t().firstCloseBody);
        prefs.set({ firstCloseNoticeShown: true });
      }
    });
    return w;
  }

  await app.whenReady();
  hardenSession();
  registerAppProtocol(rendererDir());
  protocol.handle('mb-artifact', async (request) => {
    const r = await serveArtifact(ctx, request.url);
    return new Response(typeof r.body === 'string' ? r.body : Buffer.from(r.body), {
      status: r.status,
      headers: r.headers,
    });
  });

  updates = new UpdateManager({
    fetch: (url, init) => net.fetch(url, init),
    current: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    supported: app.isPackaged && !e2e,
    downloadDir: path.join(app.getPath('temp'), 'ModelBridge-update'),
    prefs,
    onState: (state) => {
      broadcast('update:state', state);
      tray?.setUpdate(state.status === 'available' || state.status === 'downloaded' ? state.latest : null);
    },
    notifyAvailable: (version) => notify(t().updateAvailableTitle(version), t().updateAvailableBody),
    runInstaller,
    openFile: async (file) => {
      const error = await shell.openPath(file);
      if (error) throw new Error(error);
    },
    openExternal: (url) => shell.openExternal(url),
    log: (m) => logger.warn(m),
  });
  const updateManager = updates;

  const services: Services = {
    dataDir: dir,
    ctx,
    desktop,
    prefs,
    supervisor,
    logger,
    appInfo: { version: app.getVersion(), packaged: app.isPackaged, cliPath: cliShimPath() },
    shell: {
      openExternal: (url) => shell.openExternal(url),
      showItemInFolder: (p) => shell.showItemInFolder(p),
      openPath: async (p) => {
        await shell.openPath(p);
      },
      pickDirectory: async (defaultPath) => {
        if (e2e && process.env.MODELBRIDGE_E2E_PICK_DIR) return process.env.MODELBRIDGE_E2E_PICK_DIR;
        const opts = {
          properties: ['openDirectory', 'createDirectory'] as Array<'openDirectory' | 'createDirectory'>,
          ...(defaultPath ? { defaultPath } : {}),
        };
        const res =
          win && !win.isDestroyed()
            ? await dialog.showOpenDialog(win, opts)
            : await dialog.showOpenDialog(opts);
        return res.canceled ? null : (res.filePaths[0] ?? null);
      },
      saveFile: async (defaultName) => {
        if (e2e && process.env.MODELBRIDGE_E2E_SAVE_PATH) return process.env.MODELBRIDGE_E2E_SAVE_PATH;
        const opts = { defaultPath: defaultName, filters: [{ name: 'CSV', extensions: ['csv'] }] };
        const res =
          win && !win.isDestroyed()
            ? await dialog.showSaveDialog(win, opts)
            : await dialog.showSaveDialog(opts);
        return res.canceled ? null : (res.filePath ?? null);
      },
      launchDetached: async (cmd) => {
        if (e2e) {
          terminals.push(cmd);
          return;
        }
        await new Promise<void>((resolve, reject) => {
          const child = spawn(cmd.file, cmd.args, {
            detached: true,
            stdio: 'ignore',
            windowsHide: false,
            ...(cmd.env ? { env: { ...process.env, ...cmd.env } } : {}),
            ...(cmd.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
          });
          child.once('error', reject);
          child.once('spawn', () => {
            child.unref();
            resolve();
          });
        });
      },
    },
    onPrefsChanged: () => {
      tray?.setStrings(t());
      applyLoginItem();
      applyTheme();
    },
  };

  const route = createIpcRouter({
    handlers: {
      ...createAppHandlers(services),
      ...createDataHandlers(services),
      ...createAccountHandlers(services),
      ...createUsageExportHandler(services),
      ...createUpdateHandlers(updateManager),
      ...createIntegrationHandlers(services, integrationEnvironment([...selfCliCommand(), 'bridge'], e2e)),
    },
    isTrustedSender: isTrustedUrl,
    log: (m) => logger.warn(m),
  });
  registerIpc(route);

  tray = new AppTray(
    {
      open: showWindow,
      start: () => void supervisor.start(),
      stop: () => void supervisor.stop(),
      quit: () => void quitApp(),
      checkUpdates: () => {
        showWindow();
        broadcast('nav:goto', { route: 'settings' });
        void updateManager.check(true);
      },
    },
    t(),
  );
  supervisor.on('status', (st) => {
    tray?.update(st);
    broadcast('server:status', st);
  });
  tray.update(supervisor.status);

  app.on('before-quit', (e) => {
    if (quitting) return;
    e.preventDefault();
    void quitApp();
  });
  app.on('window-all-closed', () => {
    /* keep running in the tray */
  });
  app.on('activate', showWindow);

  applyTheme();
  applyLoginItem();
  const startHidden =
    process.argv.includes('--hidden') ||
    (process.platform === 'darwin' && app.getLoginItemSettings().wasOpenedAtLogin);
  win = openWindow(!startHidden);

  updateManager.start();
  await supervisor.init();
  if (prefs.get().autoStartServer && supervisor.status.state === 'stopped') void supervisor.start();
}
