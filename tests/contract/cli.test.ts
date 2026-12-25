// The `modelbridge` command line, the background server and the stdio bridge.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EXE, OPENAI_KEY, Sandbox, alive, mockApi } from './helpers.js';

let s: Sandbox;
beforeEach(() => {
  s = new Sandbox();
});
afterEach(() => s.cleanup());

describe('keys', () => {
  it('stores a key from stdin without printing it, tests it and removes it', async () => {
    const api = await mockApi();
    s.useApi(api);
    const set = await s.run(['provider', 'set-key', 'openai', '--stdin'], { input: `${OPENAI_KEY}\n` });
    expect(set.code).toBe(0);
    expect(set.out).toContain('Connection test: OK');
    expect(set.out + set.err).not.toContain(OPENAI_KEY);
    expect(await s.ok('provider', 'list')).toMatch(/openai\s+yes\s+sk-proj-…fXYZ\s+ok/);
    const bad = await s.run(['provider', 'set-key', 'openai', '--stdin'], { input: 'sk-proj-BADBADBADBADBADBAD' });
    expect(bad.out).toContain('PROVIDER_AUTH_FAILED');
    expect((await s.run(['provider', 'remove', 'openai'])).err).toContain('--yes');
    await s.ok('provider', 'remove', 'openai', '--yes');
    expect(await s.ok('provider', 'list')).toMatch(/openai\s+yes\s+not set/);
    await api.close();
  });

  it('never accepts or echoes a key given as an argument', async () => {
    const r = await s.run(['provider', 'set-key', 'openai', OPENAI_KEY]);
    expect(r.code).not.toBe(0);
    expect(r.out + r.err).not.toContain(OPENAI_KEY);
    expect((await s.run(['provider', 'set-key', 'claude-cli', '--stdin'])).err).toContain('has no API key');
  });
});

describe('administration', () => {
  it('validates settings, clients and workspaces', async () => {
    expect((await s.run(['config', 'set', 'port', '80'])).err).toContain('between 1024 and 65535');
    expect(await s.ok('config', 'set', 'timeout-text', '60')).toContain('timeout-text = 60');
    expect(await s.ok('config', 'get', 'timeout-image')).toBe('300\n');
    expect((await s.run(['client', 'add', 'x', '--grant', 'generate_text'])).err).toContain('Re-run with --yes');
    expect((await s.run(['client', 'add', 'bad name'])).code).toBe(1);
    const add = await s.ok('client', 'add', 'codex');
    expect(add).toMatch(/mb_[\w-]{43}/);
    expect(await s.ok('client', 'list')).not.toMatch(/mb_[\w-]{43}/);

    const project = path.join(s.root, 'game');
    mkdirSync(project);
    const id = /ws_\w+/.exec(await s.ok('workspace', 'add', project))![0];
    for (const folder of [s.root, s.dir, path.parse(s.root).root, path.join(s.root, 'missing'), project])
      expect((await s.run(['workspace', 'add', folder])).code, folder).toBe(1);
    expect((await s.run(['workspace', 'allow-write', id])).err).toContain('--yes');
    await s.ok('workspace', 'allow-write', id, '--yes');
    expect(await s.ok('workspace', 'list')).toContain('ALLOWED');
    expect(await s.ok('--version')).toMatch(/^modelbridge \d+\.\d+\.\d+/);
  });
});

describe('background server', () => {
  it('starts, reports, refuses a second one, stops, and cleans up after a crash', async () => {
    const port = await freePort();
    await s.ok('config', 'set', 'port', String(port));
    expect(await s.ok('status')).toBe('stopped\n');
    const pid = Number(/pid (\d+)/.exec(await s.ok('start'))![1]);
    expect(await s.ok('start')).toContain('already running');
    expect((await s.run(['serve'])).code).toBe(4);
    expect(JSON.parse(await s.ok('status', '--json'))).toMatchObject({ running: true, pid, port, activeRequests: 0 });
    expect(await s.ok('stop')).toContain('stopped');
    expect(await s.ok('stop')).toContain('not running');
    const second = Number(/pid (\d+)/.exec(await s.ok('start'))![1]);
    process.kill(second, 'SIGKILL');
    while (alive(second)) await new Promise((r) => setTimeout(r, 20));
    expect(await s.ok('status')).toContain('cleaned up');
  });

  it('reports a port in use with its own exit code', async () => {
    const other = createServer();
    const port = await new Promise<number>((r) => other.listen(0, '127.0.0.1', () => r((other.address() as { port: number }).port)));
    await s.ok('config', 'set', 'port', String(port));
    const r = await s.run(['serve']);
    expect([r.code, r.err.includes(`Port ${port} is already in use`)]).toEqual([3, true]);
    expect((await s.run(['start'])).err).toContain('failed to start');
    other.close();
  });
});

describe('stdio bridge', () => {
  const bridge = async (env: Record<string, string>, lines: string[]) => {
    const r = await s.run(['bridge'], { env, input: lines.map((l) => `${l}\n`).join('') });
    return { ...r, messages: r.out.split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>) };
  };
  const init = JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-11-25' } });
  const list = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });

  it('proxies MCP and writes nothing else to stdout', async () => {
    const token = await s.token('b', '');
    await s.serve();
    const r = await bridge({ MODELBRIDGE_TOKEN: token }, [init, '{bad', list]);
    expect(r.messages).toHaveLength(3);
    expect(r.messages).toContainEqual({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    expect(r.messages.find((m) => m.id === 1)).toMatchObject({ result: { tools: expect.any(Array) } });
    const denied = await bridge({ MODELBRIDGE_TOKEN: `mb_${'x'.repeat(43)}` }, [init]);
    expect(denied.messages).toMatchObject([{ id: 0, error: { code: -32001 } }]);
    expect(denied.err).not.toContain('x'.repeat(43));
  });

  it('answers with an error while the server is down', async () => {
    const r = await bridge({ MODELBRIDGE_TOKEN: 'mb_x', MODELBRIDGE_URL: `http://127.0.0.1:${await freePort()}/mcp` }, [init]);
    expect(r.messages).toMatchObject([{ id: 0, error: { code: -32000, message: expect.stringContaining('not reachable') } }]);
    expect(r.err).toContain('modelbridge start');
  });

  it('keeps running while stdin stays open', async () => {
    const token = await s.token('b', '');
    await s.serve();
    const child = spawn(EXE, ['--cli', 'bridge'], { env: { ...s.env, MODELBRIDGE_TOKEN: token } });
    const lines: string[] = [];
    child.stdout.on('data', (d: Buffer) => lines.push(d.toString()));
    child.stdin.write(`${init}\n`);
    while (!lines.join('').includes('serverInfo')) await new Promise((r) => setTimeout(r, 20));
    const exit = new Promise((r) => child.once('exit', r));
    child.stdin.end();
    expect(await exit).toBe(0);
  });
});

async function freePort(): Promise<number> {
  const srv = createServer();
  const port = await new Promise<number>((r) => srv.listen(0, '127.0.0.1', () => r((srv.address() as { port: number }).port)));
  await new Promise((r) => srv.close(r));
  return port;
}
