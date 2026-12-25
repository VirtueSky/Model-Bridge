import { release } from 'node:os';
import path from 'node:path';
import { app, BrowserWindow, nativeTheme, type BrowserWindowConstructorOptions } from 'electron';
import { hardenWebContents, rendererEntryUrl } from './security.js';

export interface MainWindowOptions {
  show: boolean;
  log(message: string): void;
}

export const TITLE_BAR_HEIGHT = 48;

/** Windows 11 22H2 is the first build with the acrylic window material. */
export function supportsGlass(platform: NodeJS.Platform = process.platform, osRelease = release()): boolean {
  if (platform === 'darwin') return true;
  return platform === 'win32' && Number(osRelease.split('.')[2] ?? 0) >= 22621;
}

const overlay = () => ({
  color: '#00000000',
  symbolColor: nativeTheme.shouldUseDarkColors ? '#f2f4f8' : '#1c2130',
  height: TITLE_BAR_HEIGHT,
});

/** The page draws its own title bar; the OS still draws the window buttons. */
function chrome(glass: boolean): BrowserWindowConstructorOptions {
  const background = glass ? '#00000000' : nativeTheme.shouldUseDarkColors ? '#12151f' : '#e9eefb';
  if (process.platform === 'darwin')
    return {
      backgroundColor: background,
      vibrancy: 'under-window',
      visualEffectState: 'active',
      titleBarStyle: 'hidden',
      titleBarOverlay: { height: TITLE_BAR_HEIGHT },
    };
  if (process.platform === 'win32')
    return {
      backgroundColor: background,
      titleBarStyle: 'hidden',
      titleBarOverlay: overlay(),
      ...(glass ? { backgroundMaterial: 'acrylic' as const } : {}),
    };
  return { backgroundColor: background };
}

export function createMainWindow(opts: MainWindowOptions): BrowserWindow {
  const glass = supportsGlass();
  const win = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 900,
    minHeight: 600,
    show: false,
    title: 'ModelBridge',
    ...chrome(glass),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(app.getAppPath(), 'out', 'preload', 'index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      spellcheck: false,
    },
  });
  hardenWebContents(win.webContents, { log: opts.log });
  // The page paints an opaque backdrop unless the window really is see-through.
  if (glass) win.webContents.on('dom-ready', () => void win.webContents.insertCSS(':root { --backdrop-alpha: 42%; }'));
  if (process.platform === 'win32') {
    const sync = () => win.setTitleBarOverlay(overlay());
    nativeTheme.on('updated', sync);
    win.once('closed', () => nativeTheme.off('updated', sync));
  }
  if (opts.show) win.once('ready-to-show', () => win.show());
  void win.loadURL(rendererEntryUrl());
  return win;
}
