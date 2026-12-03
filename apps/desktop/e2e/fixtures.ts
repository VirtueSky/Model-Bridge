// Shared helpers for Playwright Electron tests. Every test gets a throwaway
// data directory (MODELBRIDGE_HOME), an isolated keychain service and a free
// port, so the developer's real ModelBridge data is never touched.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { createRepos, openDatabase } from '@modelbridge/storage-local';

export const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as { port: number };
      srv.close(() => resolve(port));
    });
  });
}

export interface TestData {
  dir: string;
  port: number;
  keyringService: string;
  cleanup(): void;
}

export interface SeedOptions {
  prefs?: Record<string, unknown>;
  outputDir?: boolean;
}

/** Creates a data dir with a free port and desktop prefs (server auto-start off unless asked). */
export async function createTestData(opts: SeedOptions = {}): Promise<TestData> {
  const dir = mkdtempSync(path.join(tmpdir(), 'mb-e2e-'));
  const port = await freePort();
  const db = openDatabase(path.join(dir, 'modelbridge.db'));
  const repos = createRepos(db);
  const outputDir = path.join(dir, 'artifacts');
  if (opts.outputDir !== false) {
    const { mkdirSync } = await import('node:fs');
    mkdirSync(outputDir, { recursive: true });
  }
  repos.settings.update({ port, ...(opts.outputDir !== false ? { outputDir } : {}) });
  db.close();
  writeFileSync(
    path.join(dir, 'desktop.json'),
    JSON.stringify({
      autoStartServer: false,
      wizardCompleted: true,
      firstCloseNoticeShown: true,
      language: 'en',
      ...opts.prefs,
    }),
  );
  return {
    dir,
    port,
    keyringService: `ModelBridge-e2e-${process.pid}-${Date.now()}`,
    cleanup: () => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }),
  };
}

export interface LaunchedApp {
  app: ElectronApplication;
  page: Page;
  /** Quits through the app's own Quit path (stops an app-owned server; `choice` answers the external-server question). */
  quit(choice?: 'stop' | 'keep'): Promise<void>;
}

/** Sandboxed home for client integrations: never read or write the developer's real client configs. */
export function integrationSandbox(
  data: TestData,
  extra: { pathDirs?: string[]; runEnv?: Record<string, string> } = {},
): string {
  const home = path.join(data.dir, 'client-home');
  return JSON.stringify({
    home,
    env: {
      PATH: (extra.pathDirs ?? []).join(path.delimiter),
      CLAUDE_CONFIG_DIR: home,
      CODEX_HOME: path.join(home, '.codex'),
      APPDATA: path.join(home, 'Roaming'),
      LOCALAPPDATA: path.join(home, 'Local'),
    },
    runEnv: extra.runEnv ?? {},
  });
}

export async function launchApp(
  data: TestData,
  extraEnv: Record<string, string> = {},
  args: string[] = [],
): Promise<LaunchedApp> {
  const app = await electron.launch({
    args: [APP_DIR, ...args],
    cwd: APP_DIR,
    env: {
      ...process.env,
      MODELBRIDGE_HOME: data.dir,
      MODELBRIDGE_KEYRING_SERVICE: data.keyringService,
      MODELBRIDGE_E2E: '1',
      MODELBRIDGE_E2E_INTEGRATION_ENV: integrationSandbox(data),
      // CLI account providers never see the developer's real claude/codex (tests opt in with cliProviderEnv).
      MODELBRIDGE_E2E_CLI_ENV: JSON.stringify({ PATH: path.join(data.dir, 'no-cli') }),
      MODELBRIDGE_CLAUDE_PATH: path.join(data.dir, 'no-cli', 'claude'),
      MODELBRIDGE_CODEX_PATH: path.join(data.dir, 'no-cli', 'codex'),
      ...extraEnv,
    },
  });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  return {
    app,
    page,
    async quit(choice) {
      try {
        await app.evaluate(async (_e, c) => {
          const hooks = (globalThis as { __mbTest?: { quit(choice?: string): Promise<void> } }).__mbTest;
          await hooks?.quit(c);
        }, choice);
      } catch {
        /* app already gone */
      }
      await app.close().catch(() => {});
    },
  };
}

/** PIDs of processes whose command line contains `needle` (Windows: CIM; POSIX: ps). */
export async function processesMatching(needle: string): Promise<number[]> {
  const { execFileSync } = await import('node:child_process');
  if (process.platform === 'win32') {
    const escaped = needle.replace(/'/g, "''");
    const out = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains('${escaped}') -and $_.Name -ne 'powershell.exe' } | ForEach-Object { $_.ProcessId }`,
      ],
      { encoding: 'utf8', windowsHide: true },
    );
    return out.split(/\s+/).filter(Boolean).map(Number);
  }
  const out = execFileSync('ps', ['-ax', '-o', 'pid=,command='], { encoding: 'utf8' });
  return out
    .split('\n')
    .filter((l) => l.includes(needle) && !l.includes('ps -ax'))
    .map((l) => Number(l.trim().split(/\s+/)[0]));
}

export interface SeedReady {
  token: string;
  clientId: string;
}

/** Stores the mock OpenAI key, enables a text model as default and creates a client. */
const requireHere = createRequire(import.meta.url);
const ELECTRON_BIN = requireHere('electron') as unknown as string;
const KEYRING_MODULE = requireHere.resolve('@napi-rs/keyring');

/**
 * Writes/deletes a keychain item through the Electron binary, not this node process.
 * macOS keychain items are bound to the app that created them: if node creates the
 * item, the Electron server reading it hits an access prompt and hangs (nobody can
 * click it in CI), so every MCP call that needs the key times out.
 */
function keyringViaElectron(op: 'set' | 'delete', service: string, account: string, secret = ''): void {
  const script = `const { Entry } = require(process.env.MB_KEYRING_MODULE);
const e = new Entry(process.env.MB_KEYRING_SERVICE, process.env.MB_KEYRING_ACCOUNT);
if (process.env.MB_KEYRING_OP === 'set') e.setPassword(process.env.MB_KEYRING_SECRET);
else { try { e.deletePassword(); } catch {} }`;
  execFileSync(ELECTRON_BIN, ['-e', script], {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      MB_KEYRING_MODULE: KEYRING_MODULE,
      MB_KEYRING_SERVICE: service,
      MB_KEYRING_ACCOUNT: account,
      MB_KEYRING_OP: op,
      MB_KEYRING_SECRET: secret,
    },
    stdio: ['ignore', 'ignore', 'pipe'],
    timeout: 30_000,
  });
}

export async function seedReady(
  data: TestData,
  key: string,
  tools: string[] = ['list_available_models', 'generate_text'],
): Promise<SeedReady> {
  const { ClientService } = await import('@modelbridge/core');
  const { credentialRef } = await import('@modelbridge/storage-local');
  const { ulidIds } = await import('@modelbridge/local-server');
  keyringViaElectron('set', data.keyringService, credentialRef('openai'), key);
  const db = openDatabase(path.join(data.dir, 'modelbridge.db'));
  const repos = createRepos(db);
  repos.providers.update('openai', { credentialRef: credentialRef('openai'), maskedKey: 'sk-…cdef' });
  repos.models.upsert({
    providerId: 'openai',
    modelId: 'gpt-mock-text',
    displayName: null,
    capabilities: ['text'],
    enabled: true,
    constraints: null,
    source: 'user',
    validation: 'valid',
    checkedAt: null,
  });
  repos.models.setDefault({ capability: 'text', scope: '*', providerId: 'openai', modelId: 'gpt-mock-text' });
  const issued = new ClientService(repos.clients, ulidIds, { now: () => new Date() }).create(
    'e2e-client',
    tools as never,
  );
  db.close();
  return { token: issued.token, clientId: issued.client.id };
}

export async function clearKeyring(data: TestData): Promise<void> {
  const { credentialRef } = await import('@modelbridge/storage-local');
  for (const p of ['openai', 'anthropic'] as const) keyringViaElectron('delete', data.keyringService, credentialRef(p));
}

const FAKE_CLI = path.resolve(APP_DIR, '../../packages/client-integrations/test/fixtures/fake-cli.cjs');
// Windows: a compiled launcher instead of a node.exe copy, so `--flag` arguments reach the fake script.
const { installFakeCliExe, fakeCliExeEnv } = requireHere(
  path.resolve(APP_DIR, '../../packages/client-integrations/test/fixtures/fake-cli-exe.cjs'),
) as { installFakeCliExe: (binDir: string, name: string) => string; fakeCliExeEnv: () => Record<string, string> };

/** Puts a fake `claude`/`codex` executable (records args, emulates `mcp add/remove`) into the integration sandbox. */
export async function installFakeCli(
  data: TestData,
  names: Array<'claude' | 'codex'>,
): Promise<{ pathDirs: string[]; runEnv: Record<string, string>; log: string }> {
  const { chmodSync, mkdirSync: mk, writeFileSync: wf } = await import('node:fs');
  const home = path.join(data.dir, 'client-home');
  const bin = path.join(home, 'bin');
  mk(bin, { recursive: true });
  const log = path.join(home, 'cli-calls.log');
  wf(log, '');
  for (const name of names) {
    if (process.platform === 'win32') installFakeCliExe(bin, name);
    else {
      wf(
        path.join(bin, name),
        `#!/bin/sh\nFAKE_CLI_SCRIPT_MODE=1 FAKE_CLI_NAME=${name} exec "${process.execPath}" "${FAKE_CLI}" "$@"\n`,
      );
      chmodSync(path.join(bin, name), 0o755);
    }
  }
  return {
    pathDirs: [bin],
    log,
    runEnv: {
      ...(process.platform === 'win32'
        ? fakeCliExeEnv()
        : { NODE_OPTIONS: `--require "${FAKE_CLI.split(path.sep).join('/')}"` }),
      FAKE_CLI_LOG: log,
      CLAUDE_CONFIG_DIR: home,
      CODEX_HOME: path.join(home, '.codex'),
    },
  };
}

/**
 * Env for the app's CLI account providers (claude-cli, codex-cli) backed by the fake CLIs from
 * installFakeCli. `authFile` holds "logged_in" / "logged_out" and can be rewritten mid-test.
 */
export function cliProviderEnv(
  data: TestData,
  cli: { pathDirs: string[]; log: string },
  auth: 'logged_in' | 'logged_out' = 'logged_in',
): { MODELBRIDGE_E2E_CLI_ENV: string; authFile: string } {
  const authFile = path.join(data.dir, 'client-home', 'fake-auth.txt');
  writeFileSync(authFile, auth);
  return {
    authFile,
    MODELBRIDGE_E2E_CLI_ENV: JSON.stringify({
      PATH: cli.pathDirs.join(path.delimiter),
      HOME: path.join(data.dir, 'client-home'),
      FAKE_CLI_LOG: cli.log,
      FAKE_CLI_AUTH_FILE: authFile,
      ...(process.platform === 'win32'
        ? fakeCliExeEnv()
        : {}),
    }),
  };
}
