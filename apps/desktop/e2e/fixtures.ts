// Shared helpers for tests of the real desktop app (debug build), driven through
// WebView2's DevTools port. Every test gets a throwaway data folder, an isolated
// keychain service and free ports: the developer's own data is never touched.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from '@playwright/test';

export const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TARGET = path.resolve(APP_DIR, '../../target/debug');
export const APP_EXE = path.join(TARGET, 'ModelBridge.exe');
const CLI_EXE = path.join(TARGET, 'modelbridge-cli.exe');
const CONTRACT = path.resolve(APP_DIR, '../../tests/contract');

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
  /** Not synchronous: WebView2 only exits once our DevTools connection has closed. */
  cleanup(): Promise<void>;
}

export interface SeedOptions {
  prefs?: Record<string, unknown>;
  outputDir?: boolean;
}

/** Runs the `modelbridge` command on the test's data. */
export function cli(data: Pick<TestData, 'dir' | 'keyringService'>, args: string[], input = ''): string {
  return execFileSync(CLI_EXE, args, {
    input,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      ...process.env,
      MODELBRIDGE_HOME: data.dir,
      MODELBRIDGE_KEYRING_SERVICE: data.keyringService,
      MODELBRIDGE_CLAUDE_PATH: path.join(data.dir, 'no-cli'),
      MODELBRIDGE_CODEX_PATH: path.join(data.dir, 'no-cli'),
    },
  });
}

export const openDb = (data: TestData) => new DatabaseSync(path.join(data.dir, 'modelbridge.db'));

/** Creates a data dir with a free port and desktop prefs (server auto-start off unless asked). */
export async function createTestData(opts: SeedOptions = {}): Promise<TestData> {
  const dir = mkdtempSync(path.join(tmpdir(), 'mb-e2e-'));
  const port = await freePort();
  const data = {
    dir,
    port,
    keyringService: `ModelBridge-e2e-${process.pid}-${Date.now()}`,
    cleanup: () => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
  };
  cli(data, ['config', 'set', 'port', String(port)]);
  if (opts.outputDir !== false) {
    const outputDir = path.join(dir, 'artifacts');
    mkdirSync(outputDir);
    cli(data, ['config', 'set', 'output-dir', outputDir]);
  }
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
  return data;
}

export interface ServerStatus {
  state: string;
  owner: string | null;
  pid: number | null;
  port: number | null;
}

export interface LaunchedApp {
  page: Page;
  pid: number;
  /** Asks the app itself (app.rs `listen_for_tests`). */
  ask<T = unknown>(command: 'show' | 'close' | 'open' | 'status' | 'tooltip' | 'terminals' | 'notices'): Promise<T>;
  /** Page of a window opened again, also by a restarted app. */
  reopened(): Promise<Page>;
  /** Quits like the tray menu; `choice` answers the external-server question. */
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
  exe = APP_EXE,
): Promise<LaunchedApp> {
  if (!existsSync(APP_EXE)) throw new Error('Build the app first: pnpm --filter desktop test:e2e does it.');
  const cdp = Number(extraEnv.MODELBRIDGE_E2E_CDP ?? (await freePort()));
  const child = spawn(exe, [], {
    env: {
      ...process.env,
      MODELBRIDGE_HOME: data.dir,
      MODELBRIDGE_KEYRING_SERVICE: data.keyringService,
      MODELBRIDGE_E2E: '1',
      MODELBRIDGE_E2E_CDP: String(cdp),
      MODELBRIDGE_E2E_INTEGRATION_ENV: integrationSandbox(data),
      // CLI account providers never see the developer's real claude/codex (tests opt in with cliProviderEnv).
      MODELBRIDGE_E2E_CLI_ENV: JSON.stringify({ PATH: path.join(data.dir, 'no-cli') }),
      ...extraEnv,
    },
  });
  let log = '';
  child.stderr.on('data', (d: Buffer) => (log += d.toString()));
  const exited = new Promise<void>((r) => child.once('exit', () => r()));
  const waiting: ((answer: string) => void)[] = [];
  createInterface({ input: child.stdout }).on('line', (l) => {
    if (l.startsWith('E2E ')) waiting.shift()?.(l.slice(4));
  });
  const send = (command: string) =>
    new Promise<string>((resolve) => {
      waiting.push(resolve);
      child.stdin.write(`${command}\n`);
    });
  let connection: Browser | null = null;
  const attach = async (first = false): Promise<Page> => {
    const until = Date.now() + 30_000;
    for (;;) {
      const browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`).catch(() => null);
      const page = browser?.contexts()[0]?.pages().find((p) => p.url().includes('tauri.localhost'));
      if (page) {
        connection = browser;
        await page.locator('#root > *').first().waitFor();
        return page;
      }
      await browser?.close();
      if (Date.now() > until || (first && child.exitCode !== null)) throw new Error(`The app window did not open.\n${log}`);
      await new Promise((r) => setTimeout(r, 100));
    }
  };
  const page = await attach(true).catch((e: unknown) => {
    child.kill();
    throw e;
  });
  return {
    page,
    pid: child.pid!,
    ask: async <T>(command: string) => JSON.parse(await send(command)) as T,
    reopened: () => attach(),
    async quit(choice = 'stop') {
      if (child.exitCode !== null) return void (await connection?.close().catch(() => undefined));
      child.stdin.write(`quit ${choice}\n`);
      await connection?.close().catch(() => undefined);
      await Promise.race([exited, new Promise((r) => setTimeout(r, 15_000))]);
      if (child.exitCode === null) {
        child.kill();
        throw new Error(`The app did not quit.\n${log}`);
      }
    },
  };
}

/** PIDs of processes whose command line contains `needle` (Windows: CIM; POSIX: ps). */
export async function processesMatching(needle: string): Promise<number[]> {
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
export async function seedReady(
  data: TestData,
  key: string,
  tools: string[] = ['list_available_models', 'generate_text'],
): Promise<SeedReady> {
  cli(data, ['provider', 'set-key', 'openai', '--stdin', '--no-test'], key);
  cli(data, ['model', 'add', 'openai', 'gpt-mock-text', '--cap', 'text', '--enable', '--no-validate']);
  cli(data, ['model', 'set-default', 'text', 'openai', 'gpt-mock-text']);
  const token = /once\): (mb_\S+)/.exec(cli(data, ['client', 'add', 'e2e-client']))![1]!;
  const db = openDb(data);
  const { id } = db.prepare("SELECT id FROM clients WHERE name = 'e2e-client'").get() as { id: string };
  db.prepare('DELETE FROM client_permissions WHERE client_id = ?').run(id);
  for (const t of tools) db.prepare('INSERT INTO client_permissions (client_id, tool) VALUES (?, ?)').run(id, t);
  db.close();
  return { token, clientId: id };
}

export async function clearKeyring(data: TestData): Promise<void> {
  for (const p of ['openai', 'anthropic']) cli(data, ['provider', 'remove', p, '--yes']);
}

const FAKE_CLI = path.join(CONTRACT, 'fake-cli.cjs');
// Windows: a compiled launcher instead of a node.exe copy, so `--flag` arguments reach the fake script.
const { installFakeCliExe, fakeCliExeEnv } = createRequire(import.meta.url)(
  path.join(CONTRACT, 'fake-cli-exe.cjs'),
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
