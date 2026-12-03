import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ProviderError } from '@modelbridge/core';
import { createLogger } from '../src/logger.js';
import { AlreadyRunningError, readControl } from '../src/runtime-files.js';
import { ConfigError, PortInUseError, startServer } from '../src/server.js';
import { OPENAI_KEY, bootServer, connect, parseToolError, type Era, type TestServer } from './helpers.js';

let ts: TestServer | null = null;
afterEach(async () => {
  await ts?.cleanup();
  ts = null;
});

const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

const initBody = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'raw', version: '1' } },
};

/** node:http lets us send an arbitrary Host header (fetch overrides it). */
const rawPost = (port: number, headers: Record<string, string>, body: string) =>
  new Promise<number>((resolve, reject) => {
    const req = httpRequest(
      { host: '127.0.0.1', port, path: '/mcp', method: 'POST', headers: { 'content-type': 'application/json', ...headers } },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      },
    );
    req.on('error', reject);
    req.end(body);
  });

const waitFor = async (cond: () => boolean, ms = 3000) => {
  const until = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > until) throw new Error('timeout waiting for condition');
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe('9.1 loopback server and health', () => {
  it('binds to 127.0.0.1 and exposes a minimal health endpoint', async () => {
    ts = await bootServer();
    expect(ts.srv.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    const res = await fetch(`http://127.0.0.1:${ts.srv.port}/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok', version: expect.any(String) });
  });

  it('fails clearly when the port is in use and leaves the other process alone', async () => {
    const blocker = createServer((_q, r) => r.end('other')).listen(0, '127.0.0.1');
    await new Promise((r) => blocker.once('listening', r));
    const port = (blocker.address() as AddressInfo).port;
    const dir = mkdtempSync(join(tmpdir(), 'mb-port-'));
    await expect(startServer({ dataDir: dir, port, logger: createLogger({ stderr: false }) })).rejects.toBeInstanceOf(PortInUseError);
    expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe('other');
    expect(existsSync(join(dir, 'server.lock'))).toBe(false);
    blocker.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('refuses a non-loopback bind configuration', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mb-host-'));
    const first = await bootServer({ dir });
    first.srv.app.repos.settings.update({ host: '0.0.0.0' });
    await first.srv.close();
    await expect(startServer({ dataDir: dir, port: 0, logger: createLogger({ stderr: false }) })).rejects.toBeInstanceOf(ConfigError);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('9.2 host/origin validation, body limit and bearer auth', () => {
  it('rejects foreign Host and Origin with 403, allows CLI clients without Origin', async () => {
    ts = await bootServer();
    const token = ts.token('a');
    const auth = { authorization: `Bearer ${token}` };
    expect(await rawPost(ts.srv.port, { ...auth, host: `evil.example.com:${ts.srv.port}` }, JSON.stringify(initBody))).toBe(403);
    expect(await rawPost(ts.srv.port, { ...auth, host: `192.168.1.10:${ts.srv.port}` }, JSON.stringify(initBody))).toBe(403);
    expect((await post(ts.srv.url, initBody, { ...auth, origin: 'https://evil.example.com' })).status).toBe(403);
    expect((await post(ts.srv.url, initBody, auth)).status).toBe(200);
  });

  it('rejects oversized bodies with 413 before parsing', async () => {
    ts = await bootServer();
    ts.srv.app.repos.settings.update({ maxBodyBytes: 1024 });
    const res = await post(ts.srv.url, 'x'.repeat(5000), { authorization: `Bearer ${ts.token('a')}` });
    expect(res.status).toBe(413);
  });

  it('requires a valid bearer token and never logs it', async () => {
    ts = await bootServer();
    const missing = await post(ts.srv.url, initBody);
    expect(missing.status).toBe(401);
    expect(await missing.json()).toMatchObject({ error: { code: 'AUTH_REQUIRED' } });
    const fake = 'mb_' + 'Z'.repeat(43);
    expect((await post(ts.srv.url, initBody, { authorization: `Bearer ${fake}` })).status).toBe(401);
    expect(ts.logger.lines.join('\n')).not.toContain(fake);
  });
});

describe.each<Era>(['legacy', 'modern'])('9.3 MCP over HTTP (%s era)', (era) => {
  it('lists only permitted tools and executes them', async () => {
    ts = await bootServer();
    const full = await connect(ts.srv.url, ts.token('full'), era);
    const limited = await connect(ts.srv.url, ts.token('limited', ['list_available_models', 'generate_text']), era);
    expect((await limited.listTools()).tools.map((t) => t.name).sort()).toEqual(['generate_text', 'list_available_models']);
    expect((await full.listTools()).tools).toHaveLength(6);

    const r = await limited.callTool({ name: 'generate_text', arguments: { prompt: 'ping' } });
    expect(r.isError).toBeFalsy();
    expect(r.structuredContent).toMatchObject({ text: 'echo: ping', provider: 'openai', model: 'gpt-text-x' });

    const denied = await limited.callTool({ name: 'generate_image', arguments: { prompt: 'x' } });
    expect(denied.isError).toBe(true);
    expect(parseToolError(denied).code).toBe('PERMISSION_DENIED');

    const bad = await full.callTool({ name: 'generate_text', arguments: { prompt: 'x', shell_command: 'rm' } });
    expect(parseToolError(bad).code).toBe('INVALID_INPUT');
    await full.close();
    await limited.close();
  });

  it('generates an image into the output folder', async () => {
    ts = await bootServer();
    const c = await connect(ts.srv.url, ts.token('claude-code'), era);
    const r = await c.callTool({ name: 'generate_image', arguments: { prompt: 'neon city', size: '1024x1536' } });
    const s = r.structuredContent as { file_path: string; artifact_id: string };
    expect(existsSync(s.file_path)).toBe(true);
    expect((r.content as { type: string }[]).some((x) => x.type === 'image')).toBe(true);
    const got = await c.callTool({ name: 'get_artifact', arguments: { artifact_id: s.artifact_id } });
    expect(got.structuredContent).toMatchObject({ artifact_id: s.artifact_id });
    await c.close();
  });
});

describe('9.3 stateless behaviour', () => {
  it('answers legacy initialize without a session id and rejects DELETE/GET with 405', async () => {
    ts = await bootServer();
    const auth = { authorization: `Bearer ${ts.token('a')}` };
    const init = await post(ts.srv.url, initBody, auth);
    expect(init.status).toBe(200);
    expect(init.headers.get('mcp-session-id')).toBeNull();
    expect((await fetch(ts.srv.url, { method: 'DELETE', headers: auth })).status).toBe(405);
    expect((await fetch(ts.srv.url, { method: 'GET', headers: { ...auth, accept: 'text/event-stream' } })).status).toBe(405);
  });

  it('authenticates each request independently: interleaved clients and revocation', async () => {
    ts = await bootServer();
    const a = await connect(ts.srv.url, ts.token('a', ['list_available_models']));
    const b = await connect(ts.srv.url, ts.token('b', ['generate_text']));
    const [la, lb] = await Promise.all([a.listTools(), b.listTools()]);
    expect(la.tools.map((t) => t.name)).toEqual(['list_available_models']);
    expect(lb.tools.map((t) => t.name)).toEqual(['generate_text']);
    ts.srv.app.clients.revoke('b');
    await expect(b.listTools()).rejects.toThrow();
    await a.close();
  });
});

describe('9.4 cancellation', () => {
  it('client abort cancels the provider call and records cancelled', async () => {
    ts = await bootServer();
    ts.control.slow = true;
    const c = await connect(ts.srv.url, ts.token('a'), 'modern');
    const ac = new AbortController();
    const p = c.callTool({ name: 'generate_text', arguments: { prompt: 'slow' } }, { signal: ac.signal }).catch((e: unknown) => e);
    await waitFor(() => ts!.control.calls.length === 1);
    ac.abort();
    await p;
    await waitFor(() => ts!.control.aborted === 1);
    await waitFor(() => ts!.srv.app.repos.requests.list({ state: 'cancelled' }).length === 1);
  });

  it('legacy notifications/cancelled cancels the matching request', async () => {
    ts = await bootServer();
    ts.control.slow = true;
    const auth = { authorization: `Bearer ${ts.token('legacy')}`, 'mcp-protocol-version': '2025-06-18' };
    await post(ts.srv.url, initBody, auth);
    const call = post(
      ts.srv.url,
      { jsonrpc: '2.0', id: 42, method: 'tools/call', params: { name: 'generate_text', arguments: { prompt: 'slow' } } },
      auth,
    );
    await waitFor(() => ts!.control.calls.length === 1);
    const n = await post(ts.srv.url, { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 42 } }, auth);
    expect(n.status).toBe(202);
    await call.catch(() => undefined);
    await waitFor(() => ts!.srv.app.repos.requests.list({ state: 'cancelled' }).length === 1);
    expect(ts.control.aborted).toBe(1);
  });
});

describe('9.5 graceful shutdown', () => {
  it('stops accepting, cancels in-flight work after the drain deadline and cleans up', async () => {
    ts = await bootServer();
    ts.srv.app.repos.settings.update({ shutdownDrainMs: 100 });
    ts.control.slow = true;
    const c = await connect(ts.srv.url, ts.token('a'));
    const p = c.callTool({ name: 'generate_text', arguments: { prompt: 'slow' } }).catch((e: unknown) => e);
    await waitFor(() => ts!.control.calls.length === 1);
    const { dir } = ts;
    const requests = ts.srv.app.repos.requests;
    const pending = requests.list()[0]!.id;
    await ts.srv.close('test');
    await p;
    expect(ts.control.aborted).toBe(1);
    expect(existsSync(join(dir, 'control.json'))).toBe(false);
    expect(existsSync(join(dir, 'server.lock'))).toBe(false);
    const reopened = await startServer({ dataDir: dir, port: 0, logger: createLogger({ stderr: false }) });
    expect(reopened.app.repos.requests.get(pending)?.state).toBe('cancelled');
    await reopened.close();
    rmSync(dir, { recursive: true, force: true });
    ts = null;
  });
});

describe('9.6 single instance lock', () => {
  it('refuses a second server for the same data directory', async () => {
    ts = await bootServer();
    await expect(startServer({ dataDir: ts.dir, port: 0, logger: createLogger({ stderr: false }) })).rejects.toBeInstanceOf(
      AlreadyRunningError,
    );
    expect((await fetch(`http://127.0.0.1:${ts.srv.port}/health`)).status).toBe(200);
  });

  it('reclaims a stale lock left by a dead process', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mb-stale-'));
    writeFileSync(join(dir, 'server.lock'), JSON.stringify({ pid: 999_999_999, startedAt: 'x' }));
    const srv = await startServer({ dataDir: dir, port: 0, logger: createLogger({ stderr: false }) });
    expect(JSON.parse(readFileSync(join(dir, 'server.lock'), 'utf8')).pid).toBe(process.pid);
    await srv.close();
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('9.7 logging', () => {
  it('redacts API keys and tokens from log files', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mb-log-'));
    const logDir = join(dir, 'logs');
    ts = await bootServer({ dir });
    // Swap in a file logger for this assertion by failing a call with a key-bearing provider message.
    ts.control.failWith = new ProviderError({ provider: 'openai', kind: 'http', status: 401, message: `bad key ${OPENAI_KEY}` });
    const logger = createLogger({ dir: logDir, stderr: false });
    logger.error('provider failure', { err: ts.control.failWith, authorization: `Bearer ${ts.token('x')}` });
    const token = ts.token('y');
    const c = await connect(ts.srv.url, token);
    const r = await c.callTool({ name: 'generate_text', arguments: { prompt: 'hi' } });
    expect(parseToolError(r).code).toBe('PROVIDER_AUTH_FAILED');
    const fileText = readdirSync(logDir).map((f) => readFileSync(join(logDir, f), 'utf8')).join('');
    expect(fileText).toContain('[REDACTED]');
    expect(fileText).not.toContain(OPENAI_KEY);
    expect(ts.logger.lines.join('\n')).not.toContain(token);
    expect(JSON.stringify(r)).not.toContain(OPENAI_KEY);
  });
});

describe('9.8 control channel', () => {
  it('requires the admin secret, rejects MCP tokens, and shuts down gracefully', async () => {
    ts = await bootServer();
    const info = readControl(join(ts.dir, 'control.json'))!;
    expect(info.port).toBe(ts.srv.port);
    const base = `http://127.0.0.1:${ts.srv.port}/_control`;
    const mcpToken = ts.token('a');
    expect((await fetch(`${base}/status`, { headers: { authorization: `Bearer ${mcpToken}` } })).status).toBe(401);
    const status = await fetch(`${base}/status`, { headers: { authorization: `Bearer ${info.secret}` } });
    expect(await status.json()).toMatchObject({ status: 'running', pid: process.pid, activeRequests: 0 });
    const stop = await fetch(`${base}/shutdown`, { method: 'POST', headers: { authorization: `Bearer ${info.secret}` } });
    expect(stop.status).toBe(202);
    await ts.srv.closed;
    expect(existsSync(join(ts.dir, 'control.json'))).toBe(false);
    rmSync(ts.dir, { recursive: true, force: true });
    ts = null;
  });
});
