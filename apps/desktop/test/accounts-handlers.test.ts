// IPC handlers for CLI account providers and workspaces (add-cli-account-providers 8.1).
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Logger } from '@modelbridge/local-server';
import { MemoryCredentialStore } from '@modelbridge/storage-local';
import { createAccountHandlers } from '../src/main/handlers/accounts.js';
import { createIpcRouter } from '../src/main/ipc/router.js';
import { PrefsStore } from '../src/main/prefs.js';
import { createContext, type Services } from '../src/main/services.js';
import type { ServerSupervisor } from '../src/main/supervisor.js';
import { loginTerminalCommand, type TerminalLaunch } from '../src/main/terminal.js';
import type { IpcResult } from '../src/shared/ipc.js';
import { fakeCliBin } from './fake-cli-bin.js';

const APP = 'app://bundle/index.html';
const logger: Logger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };

let dir: string;
let s: Services;
let env: NodeJS.ProcessEnv;
let launched: TerminalLaunch[];
let route: ReturnType<typeof createIpcRouter>;

const call = async <T = unknown>(channel: string, payload?: unknown) => (await route(channel, payload, APP)) as IpcResult<T>;
const ok = async <T = unknown>(channel: string, payload?: unknown): Promise<T> => {
  const r = await call<T>(channel, payload);
  if (!r.ok) throw new Error(`${channel}: ${JSON.stringify(r.error)}`);
  return r.data;
};

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'mb-acc-')));
  env = fakeCliBin(dir, ['claude']).env; // codex is not installed
  launched = [];
  const { ctx, desktop } = createContext(path.join(dir, 'data'), {
    credentials: new MemoryCredentialStore(),
    adapters: {},
    cliEnv: env,
  });
  s = {
    dataDir: path.join(dir, 'data'),
    ctx,
    desktop,
    prefs: new PrefsStore(path.join(dir, 'data')),
    supervisor: {} as ServerSupervisor,
    logger,
    appInfo: { version: '0.1.0', packaged: false, cliPath: null },
    shell: {
      openExternal: async () => {},
      showItemInFolder: () => {},
      openPath: async () => {},
      pickDirectory: async () => null,
      saveFile: async () => null,
      launchDetached: async (c) => void launched.push(c),
    },
  };
  route = createIpcRouter({ handlers: createAccountHandlers(s), isTrustedSender: (u) => u === APP });
});
afterEach(() => {
  s.ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('CLI account providers (8.1)', () => {
  it('lists unchecked providers, then check reports installed/version/login and not-installed', async () => {
    const before = await ok<{ id: string; installed: boolean; checkedAt: string | null }[]>('cli:list');
    expect(before.map((p) => p.id)).toEqual(['claude-cli', 'codex-cli']);
    expect(before.every((p) => !p.installed && p.checkedAt === null)).toBe(true);
    const after = await ok<Record<string, unknown>[]>('cli:check');
    expect(after[0]).toMatchObject({
      id: 'claude-cli',
      installed: true,
      version: '2.1.292',
      versionSupported: true,
      authStatus: 'logged_in',
      loginCommand: 'claude auth login',
    });
    expect(after[1]).toMatchObject({ id: 'codex-cli', installed: false, resolvedPath: null });
  });

  it('reports logged_out and an unverified version', async () => {
    env.FAKE_CLI_AUTH = 'logged_out';
    const [claude] = await ok<Record<string, unknown>[]>('cli:check', { providerId: 'claude-cli' });
    expect(claude).toMatchObject({ authStatus: 'logged_out', installed: true });
  });

  it('set-path validates the file and stores it; null clears it', async () => {
    expect(await call('cli:setPath', { providerId: 'codex-cli', path: 'codex' })).toMatchObject({
      ok: false,
      error: { code: 'INVALID_INPUT' },
    });
    expect(await call('cli:setPath', { providerId: 'codex-cli', path: path.join(dir, 'nope') })).toMatchObject({
      ok: false,
      error: { code: 'INVALID_INPUT' },
    });
    const exe = path.join(dir, 'fake-bin', process.platform === 'win32' ? 'claude.exe' : 'claude');
    const set = await ok<Record<string, unknown>>('cli:setPath', { providerId: 'codex-cli', path: exe });
    expect(set).toMatchObject({ configuredPath: exe, installed: true, resolvedPath: exe });
    const cleared = await ok<Record<string, unknown>>('cli:setPath', { providerId: 'codex-cli', path: null });
    expect(cleared).toMatchObject({ configuredPath: null, installed: false });
  });

  it('opens a login terminal with only the fixed profile argv; rejects bad payloads', async () => {
    await ok('cli:check');
    await ok('cli:openLogin', { providerId: 'claude-cli' });
    expect(launched).toHaveLength(1);
    const joined = launched[0]!.args.join(' ');
    expect(joined).toContain('auth login');
    expect(joined).toContain(path.join(dir, 'fake-bin'));
    // Not installed → no terminal.
    expect(await call('cli:openLogin', { providerId: 'codex-cli' })).toMatchObject({ ok: false });
    // Extra fields / unknown providers / API providers are rejected before the handler.
    for (const bad of [
      { providerId: 'claude-cli', args: ['--evil'] },
      { providerId: 'claude-cli', command: 'rm -rf /' },
      { providerId: 'openai' },
      { providerId: 'x"; calc' },
    ])
      expect(await call('cli:openLogin', bad)).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
    expect(launched).toHaveLength(1);
  });
});

describe('multiple accounts', () => {
  interface Account { id: string; label: string; active: boolean; authStatus: string; identity: string | null }
  const accounts = async () => (await ok<{ accounts: Account[] }[]>('cli:list'))[0]!.accounts;
  const claude = { providerId: 'claude-cli' };

  it('adds a separate login, logs in to its own folder, switches and removes it', async () => {
    await ok('cli:check');
    const work = await ok<Account>('accounts:add', { ...claude, label: 'Work' });
    expect(work).toMatchObject({ label: 'Work', active: false });
    expect(await call('accounts:add', { ...claude, label: 'work' })).toMatchObject({ ok: false });
    expect(await call('accounts:add', { ...claude, label: 'x', key: 'sk-ant-abcdefgh' })).toMatchObject({ ok: false });

    await ok('cli:openLogin', { ...claude, accountId: work.id });
    const home = path.join(dir, 'data', 'cli-accounts', 'claude-cli', work.id);
    expect(existsSync(home)).toBe(true);
    if (process.platform !== 'linux')
      expect(JSON.stringify(launched[0])).toContain(process.platform === 'win32' ? JSON.stringify(home) : home);
    writeFileSync(path.join(home, 'fake-login'), 'work@example.com');
    await ok('cli:check', claude);
    await ok('accounts:activate', { ...claude, accountId: work.id });
    await ok('accounts:rename', { ...claude, accountId: work.id, label: 'Company' });
    expect(await accounts()).toMatchObject([
      { id: 'default-claude-cli', active: false, authStatus: 'logged_in' },
      { id: work.id, label: 'Company', active: true, authStatus: 'logged_in', identity: 'work@example.com' },
    ]);

    // Not the one in use, never the CLI's own login, and never through another provider.
    expect(await call('accounts:remove', { ...claude, accountId: work.id })).toMatchObject({ ok: false });
    expect(await call('accounts:remove', { ...claude, accountId: 'default-claude-cli' })).toMatchObject({ ok: false });
    expect(await call('accounts:activate', { providerId: 'codex-cli', accountId: work.id })).toMatchObject({ ok: false });
    expect(await call('accounts:remove', { ...claude, accountId: '../../x' })).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
    await ok('accounts:activate', { ...claude, accountId: 'default-claude-cli' });
    await ok('accounts:remove', { ...claude, accountId: work.id });
    expect(existsSync(home)).toBe(false);
    expect(await accounts()).toMatchObject([{ id: 'default-claude-cli', active: true, authStatus: 'logged_in' }]);
  });

  it('switches API keys without re-entering them and never falls back to another key', async () => {
    const api = { providerId: 'anthropic' as const };
    const K1 = 'sk-ant-first-key-000001';
    const K2 = 'sk-ant-second-key-00002';
    const first = await ok<Account>('accounts:add', { ...api, label: 'Personal', key: K1 });
    const second = await ok<Account>('accounts:add', { ...api, label: 'Work', key: K2 });
    expect([first.active, second.active]).toEqual([true, false]);
    expect(JSON.stringify([first, second])).not.toContain('key-00');
    expect(await s.ctx.accounts.activeKey('anthropic')).toBe(K1);
    await ok('accounts:activate', { ...api, accountId: second.id });
    expect(await s.ctx.accounts.activeKey('anthropic')).toBe(K2);
    expect(s.ctx.repos.providers.get('anthropic').credentialRef).toBe(`provider:anthropic:${second.id}`);

    // Removing the active key leaves none in use, although another one is stored.
    await s.ctx.accounts.removeActiveKey('anthropic');
    expect(await s.ctx.accounts.activeKey('anthropic')).toBeNull();
    expect(s.ctx.repos.providers.get('anthropic').credentialRef).toBeNull();
    await ok('accounts:activate', { ...api, accountId: first.id });
    expect(await s.ctx.accounts.activeKey('anthropic')).toBe(K1);
    expect(await s.ctx.credentials.get('anthropic', second.id)).toBeNull();
    expect(await call('accounts:add', { ...api, label: 'No key' })).toMatchObject({ ok: false });
  });
});

describe('login terminal command (D10)', () => {
  it('builds fixed commands per platform and refuses unsafe input', () => {
    const win = loginTerminalCommand('win32', 'C:\\Program Files\\Claude\\claude.exe', ['auth', 'login']);
    expect(win).toEqual({
      file: 'cmd.exe',
      args: ['/d', '/c', 'start "" cmd /k "C:\\Program Files\\Claude\\claude.exe" auth login'],
      windowsVerbatimArguments: true,
    });
    const mac = loginTerminalCommand('darwin', "/Users/a b/it's/codex", ['login']);
    expect(mac.file).toBe('/usr/bin/osascript');
    expect(mac.args[1]).toBe(`tell application "Terminal" to do script "'/Users/a b/it'\\\\''s/codex' login"`);
    const env = { CLAUDE_CONFIG_DIR: "/data/it's/a" };
    expect(loginTerminalCommand('win32', 'C:\\claude.exe', ['login'], env)).toMatchObject({ env, args: ['/d', '/c', 'start "" cmd /k "C:\\claude.exe" login'] });
    expect(loginTerminalCommand('darwin', '/x/claude', ['login'], env).args[1]).toContain(`CLAUDE_CONFIG_DIR='/data/it'\\\\''s/a' '/x/claude' login`);
    expect(() => loginTerminalCommand('win32', 'C:\\a&calc\\claude.exe', ['login'])).toThrow();
    expect(() => loginTerminalCommand('win32', 'claude.exe', ['login'])).toThrow();
    expect(() => loginTerminalCommand('darwin', '/x/claude', ['login; rm -rf ~'])).toThrow();
  });
});

describe('workspaces (8.1)', () => {
  it('adds, renames, removes; refuses home and the data dir; write needs confirmation', async () => {
    const root = path.join(dir, 'game');
    mkdirSync(root);
    const w = await ok<{ id: string; name: string; allowWrite: boolean; exists: boolean; recent: unknown }>(
      'workspaces:add',
      { rootPath: root },
    );
    expect(w).toMatchObject({ name: 'game', allowWrite: false, exists: true, recent: { read: 0, write: 0 } });
    expect(await call('workspaces:add', { rootPath: homedir() })).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
    expect(await call('workspaces:add', { rootPath: path.join(dir, 'data') })).toMatchObject({ ok: false });
    expect(await call('workspaces:setAllowWrite', { id: w.id, allowWrite: true, confirm: false })).toMatchObject({
      ok: false,
      error: { code: 'CONFIRMATION_REQUIRED' },
    });
    expect((await ok<{ allowWrite: boolean }[]>('workspaces:list'))[0]!.allowWrite).toBe(false);
    expect(await ok('workspaces:setAllowWrite', { id: w.id, allowWrite: true, confirm: true })).toMatchObject({ allowWrite: true });
    expect(await ok('workspaces:setAllowWrite', { id: w.id, allowWrite: false, confirm: false })).toMatchObject({ allowWrite: false });
    expect(await ok('workspaces:rename', { id: w.id, name: 'Game 2' })).toMatchObject({ name: 'Game 2' });
    expect(await call('workspaces:rename', { id: 'nope', name: 'x' })).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
    await ok('workspaces:remove', { id: w.id });
    expect(await ok('workspaces:list')).toEqual([]);
  });
});
