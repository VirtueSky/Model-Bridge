// End-to-end over HTTP MCP with fake Claude Code / Codex CLIs and no API key
// (change add-cli-account-providers, tasks 5.4 and 6.3).
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { aggregateUsageBySource, type ToolName } from '@modelbridge/core';
import { createAppContext } from '../src/context.js';
import { startServer, type RunningServer } from '../src/server.js';
import { capturingLogger, connect, parseToolError } from './helpers.js';

const FAKE = fileURLToPath(new URL('../../../packages/client-integrations/test/fixtures/fake-cli.cjs', import.meta.url));

const { installFakeCliExe, fakeCliExeEnv } = createRequire(import.meta.url)('../../../packages/client-integrations/test/fixtures/fake-cli-exe.cjs') as {
  installFakeCliExe: (binDir: string, name: string) => string;
  fakeCliExeEnv: () => Record<string, string>;
};

let dir: string;
let bin: string;
let log: string;
let ws: string;
let srv: RunningServer | null = null;
let cliEnv: NodeJS.ProcessEnv;

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'mb-cliint-')));
  bin = path.join(dir, 'bin');
  ws = path.join(dir, 'projects', 'game');
  mkdirSync(bin);
  mkdirSync(ws, { recursive: true });
  log = path.join(dir, 'calls.jsonl');
  for (const name of ['claude', 'codex'] as const) {
    if (process.platform === 'win32') installFakeCliExe(bin, name);
    else {
      const f = path.join(bin, name);
      writeFileSync(f, `#!/bin/sh\nFAKE_CLI_SCRIPT_MODE=1 FAKE_CLI_NAME=${name} exec "${process.execPath}" "${FAKE}" "$@"\n`);
      chmodSync(f, 0o755);
    }
  }
  cliEnv = {
    PATH: bin,
    ...(process.platform === 'win32'
      ? fakeCliExeEnv()
      : {}),
    FAKE_CLI_LOG: log,
    HOME: dir,
  };
});
afterEach(async () => {
  await srv?.close();
  srv = null;
  rmSync(dir, { recursive: true, force: true });
});

const calls = () =>
  existsSync(log)
    ? readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l) as { run?: boolean; name: string; pid: number; argv: string[]; cwd: string; configDir: string; envKeys: string[] })
        .filter((c) => c.run)
    : [];

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const waitFor = async (cond: () => boolean, ms = 5000) => {
  const until = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > until) throw new Error('timeout waiting for condition');
    await new Promise((r) => setTimeout(r, 20));
  }
};

async function boot() {
  // No credentials at all: only the CLI sessions.
  srv = await startServer({ dataDir: path.join(dir, 'data'), port: 0, cliEnv, logger: capturingLogger() });
  const app = srv.app;
  await app.refreshCliStatus();
  for (const p of ['claude-cli', 'codex-cli'] as const) {
    await app.registry.refresh(p, new AbortController().signal);
    app.registry.setEnabled(p, 'default', true);
    app.registry.setDefault('text', p, 'default', p);
  }
  app.registry.setDefault('text', 'claude-cli', 'default');
  return app;
}

const TOOLS: ToolName[] = ['generate_text', 'ask_claude', 'ask_codex', 'list_workspaces', 'delegate_task'];

describe('CLI providers end-to-end', () => {
  it('refreshes CLI status at startup and serves generate_text without any API key', async () => {
    const app = await boot();
    expect(app.repos.providers.get('codex-cli')).toMatchObject({ cliVersion: '0.171.0', authStatus: 'logged_in' });
    expect(app.repos.providers.get('openai').credentialRef).toBeNull();
    const c = await connect(srv!.url, app.clients.create('claude-code', TOOLS).token, 'modern');
    const r = await c.callTool({ name: 'generate_text', arguments: { prompt: 'ping' } });
    expect(r.isError).toBeFalsy();
    expect(r.structuredContent).toMatchObject({ provider: 'claude-cli', model: 'default', text: expect.stringContaining('fake claude reply') });
    await c.close();
  });

  it('Claude Code asks Codex; history and usage record provider, client and subscription source', async () => {
    const app = await boot();
    const { client, token } = app.clients.create('claude-code', TOOLS);
    const c = await connect(srv!.url, token, 'modern');
    const r = await c.callTool({ name: 'ask_codex', arguments: { prompt: 'use ask_claude to ask back' } });
    expect(r.structuredContent).toMatchObject({ provider: 'codex-cli', usage: { input_tokens: 1200, output_tokens: 300 } });
    expect(calls()).toHaveLength(1); // exactly one child process
    expect(calls()[0]!.argv).toEqual(expect.arrayContaining(['-c', 'mcp_servers={}']));
    const row = app.repos.requests.list({ clientId: client.id })[0]!;
    expect(row).toMatchObject({ tool: 'ask_codex', providerId: 'codex-cli', state: 'completed', agentMode: 'ask', content: null });
    const day = row.startedAt.slice(0, 10);
    const usage = app.repos.requests.usageDaily('2000-01-01', '2999-12-31');
    expect(usage).toEqual([expect.objectContaining({ providerId: 'codex-cli', clientId: client.id, inputTokens: 1200, outputTokens: 300 })]);
    expect(aggregateUsageBySource(usage).subscription.requestCount).toBe(1);
    expect(day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    await c.close();
  });

  it('delegate_task: lists workspaces, runs read, denies write until allowed, then lists changed files', async () => {
    const app = await boot();
    execFileSync('git', ['init', '-q', ws]);
    const w = app.repos.workspaces.add({ name: 'game', rootPath: ws });
    const c = await connect(srv!.url, app.clients.create('claude-code', TOOLS).token, 'modern');
    const list = await c.callTool({ name: 'list_workspaces', arguments: {} });
    expect(list.structuredContent).toMatchObject({ workspaces: [{ id: w.id, name: 'game', allow_write: false }] });
    expect(JSON.stringify(list)).not.toContain(ws);

    const read = await c.callTool({ name: 'delegate_task', arguments: { agent: 'codex', workspace_id: w.id, task: 'review login' } });
    expect(read.structuredContent).toMatchObject({ mode: 'read', changed_files: null });
    expect(calls().at(-1)!.cwd).toBe(ws);
    expect(existsSync(path.join(ws, 'fixed.txt'))).toBe(false);

    const denied = await c.callTool({ name: 'delegate_task', arguments: { agent: 'claude', workspace_id: w.id, task: 'fix', mode: 'write' } });
    expect(parseToolError(denied).code).toBe('PERMISSION_DENIED');
    const n = calls().length;

    app.repos.workspaces.setAllowWrite(w.id, true);
    const write = await c.callTool({ name: 'delegate_task', arguments: { agent: 'claude', workspace_id: w.id, task: 'fix', mode: 'write' } });
    expect(write.structuredContent).toMatchObject({ mode: 'write', provider: 'claude-cli', changed_files: ['fixed.txt'] });
    expect(calls()).toHaveLength(n + 1);

    const bad = await c.callTool({ name: 'delegate_task', arguments: { agent: 'codex', workspace_id: ws, task: 'x' } });
    expect(parseToolError(bad).code).toBe('INVALID_INPUT');
    expect(app.repos.requests.list().find((r) => r.tool === 'delegate_task' && r.state === 'completed')).toMatchObject({
      workspaceId: w.id,
    });
    await c.close();
  });

  it('a logged-out CLI fails with PROVIDER_AUTH_FAILED without calling another provider', async () => {
    const app = await boot();
    cliEnv.FAKE_CLI_AUTH = 'logged_out';
    await app.refreshCliStatus('codex-cli');
    const c = await connect(srv!.url, app.clients.create('claude-code', TOOLS).token, 'modern');
    const r = await c.callTool({ name: 'ask_codex', arguments: { prompt: 'hi' } });
    expect(parseToolError(r).code).toBe('PROVIDER_AUTH_FAILED');
    expect(calls()).toHaveLength(0);
    await c.close();
  });

  it('a run that reports "not logged in" marks the provider logged out', async () => {
    const app = await boot();
    cliEnv.FAKE_CLI_BEHAVIOR = 'auth';
    const c = await connect(srv!.url, app.clients.create('claude-code', TOOLS).token, 'modern');
    const r = await c.callTool({ name: 'ask_claude', arguments: { prompt: 'hi' } });
    expect(parseToolError(r).code).toBe('PROVIDER_AUTH_FAILED');
    expect(app.repos.providers.get('claude-cli').authStatus).toBe('logged_out');
    await c.close();
  });

  it('cancelling a request leaves no CLI process behind', async () => {
    const app = await boot();
    cliEnv.FAKE_CLI_BEHAVIOR = 'sleep';
    const c = await connect(srv!.url, app.clients.create('claude-code', TOOLS).token, 'modern');
    const ac = new AbortController();
    const p = c.callTool({ name: 'ask_codex', arguments: { prompt: 'slow' } }, { signal: ac.signal }).catch((e: unknown) => e);
    await waitFor(() => calls().length === 1);
    const pid = calls()[0]!.pid;
    expect(alive(pid)).toBe(true);
    ac.abort();
    await p;
    await waitFor(() => app.repos.requests.list({ state: 'cancelled' }).length === 1);
    await waitFor(() => !alive(pid));
    await c.close();
  });
});

describe('switching CLI accounts', () => {
  it('runs with the active account only, keeps every login, and a failed login marks the account that ran', async () => {
    cliEnv.CLAUDE_CODE_OAUTH_TOKEN = 'inherited-token';
    cliEnv.CLAUDE_CONFIG_DIR = path.join(dir, 'own-config');
    const app = createAppContext({ dataDir: path.join(dir, 'data'), adapters: {}, cliEnv });
    try {
      const ask = () => app.adapters['claude-cli']!.text!.generateText({ model: 'default', prompt: 'hi' }, new AbortController().signal);
      const work = await app.accounts.add('claude-cli', { label: 'Work' });
      expect(work.active).toBe(false);
      await app.refreshCliStatus('claude-cli');
      const { configDir } = app.accounts.cliSession('claude-cli', work.id);
      expect(app.repos.accounts.get(work.id)).toMatchObject({ authStatus: 'logged_out', identity: null });
      expect(app.repos.providers.get('claude-cli').authStatus).toBe('logged_in');

      writeFileSync(path.join(configDir!, 'fake-login'), 'work@example.com');
      await app.refreshCliStatus('claude-cli');
      expect(app.repos.accounts.get(work.id)).toMatchObject({ authStatus: 'logged_in', identity: 'work@example.com' });

      await ask();
      app.accounts.activate('claude-cli', work.id);
      await ask();
      app.accounts.activate('claude-cli', 'default-claude-cli');
      await ask();
      const runs = calls();
      expect(runs.map((c) => c.configDir)).toEqual([cliEnv.CLAUDE_CONFIG_DIR, configDir, cliEnv.CLAUDE_CONFIG_DIR]);
      expect(runs.map((c) => c.envKeys.includes('CLAUDE_CODE_OAUTH_TOKEN'))).toEqual([true, false, true]);

      // Switch while a run is in flight: its auth failure belongs to the account it started with.
      cliEnv.FAKE_CLI_BEHAVIOR = 'auth';
      const running = ask();
      app.accounts.activate('claude-cli', work.id);
      await expect(running).rejects.toMatchObject({ code: 'PROVIDER_AUTH_FAILED' });
      expect(app.repos.accounts.get('default-claude-cli')!.authStatus).toBe('logged_out');
      expect(app.repos.providers.get('claude-cli').authStatus).toBe('logged_in');
    } finally {
      app.close();
    }
  });
});
