// MCP over HTTP: both protocol generations, access control, tools, limits.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OPENAI_KEY, Sandbox, callTool, connect, mockApi, toolError, until, type Era, type MockApi } from './helpers.js';

let api: MockApi;
let s: Sandbox;
let token: string;

beforeAll(async () => {
  api = await mockApi();
  s = new Sandbox();
  await s.withOpenAI(api);
  token = await s.token('main');
  await s.serve();
}, 60_000);
afterAll(async () => {
  await s.cleanup();
  await api.close();
}, 30_000);

const post = (body: unknown, headers: Record<string, string> = {}, method = 'POST') =>
  fetch(s.url, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...headers,
    },
    ...(method === 'POST' ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
  });
const ping = { jsonrpc: '2.0', id: 1, method: 'ping' };
const events = (text: string) => [...text.matchAll(/^data: (.*)$/gm)].map((m) => JSON.parse(m[1]!) as Record<string, unknown>);

describe.each(['legacy', 'modern'] as Era[])('MCP client (%s)', (era) => {
  it('lists the published tools and calls them', async () => {
    const c = await connect(s.url, token, era);
    const { tools } = await c.listTools();
    expect(tools).toHaveLength(10);
    const contract = readFileSync(path.join(__dirname, '../../crates/modelbridge/assets/tools.json'), 'utf8');
    expect(tools).toEqual(JSON.parse(contract));

    const r = await callTool(c, 'generate_text', { prompt: 'xin chào', system: 'be brief', max_output_tokens: 50, temperature: 0.5 });
    expect(r.isError).toBeFalsy();
    expect(r.structuredContent).toMatchObject({
      provider: 'openai',
      model: 'gpt-mock',
      text: 'echo: xin chào',
      finish_reason: 'completed',
      usage: { input_tokens: 11, output_tokens: 7, cached_input_tokens: 2, image_count: null },
    });
    expect(JSON.parse(r.content[0]!.text!)).toEqual(r.structuredContent);
    expect(api.calls.at(-1)).toMatchObject({
      path: '/v1/responses',
      key: OPENAI_KEY,
      body: { model: 'gpt-mock', instructions: 'be brief', max_output_tokens: 50, temperature: 0.5 },
    });

    const bad = await callTool(c, 'generate_text', { prompt: '', zzz: 1 });
    expect(bad.isError).toBe(true);
    expect(toolError(bad)).toMatchObject({ code: 'INVALID_INPUT', retryable: false, request_id: expect.stringMatching(/^req_/) });
    expect(toolError(await callTool(c, 'nope'))).toMatchObject({ code: 'PERMISSION_DENIED', request_id: null });
    await c.close();
  });
});

describe('protocol details recorded from the previous server', () => {
  it('answers legacy requests as events, batches included', async () => {
    const r = await post([ping, { ...ping, id: 'b' }]);
    expect(r.headers.get('content-type')).toBe('text/event-stream');
    const all = events(await r.text());
    expect(all).toHaveLength(2);
    expect(all).toEqual(expect.arrayContaining([{ jsonrpc: '2.0', id: 1, result: {} }, { jsonrpc: '2.0', id: 'b', result: {} }]));
    const unknown = events(await (await post({ ...ping, method: 'foo/bar' })).text());
    expect(unknown[0]).toEqual({ jsonrpc: '2.0', id: 1, error: { code: -32601, message: 'Method not found' } });
    const init = { ...ping, method: 'initialize', params: { protocolVersion: '1999-01-01' } };
    expect(events(await (await post(init)).text())[0]).toMatchObject({ result: { protocolVersion: '2025-11-25' } });
  });

  it('refuses malformed requests with the same statuses', async () => {
    const status = async (...a: Parameters<typeof post>) => (await post(...a)).status;
    expect(await status(ping, { accept: 'application/json' })).toBe(406);
    expect(await status(ping, { 'content-type': 'text/plain' })).toBe(415);
    expect(await status('{nope')).toBe(400);
    expect(await status({ foo: 1 })).toBe(400);
    expect(await status(ping, { 'mcp-protocol-version': '1999-01-01' })).toBe(400);
    expect(await status(ping, { 'mcp-protocol-version': '2026-07-28' })).toBe(400);
    expect(await status(null, {}, 'GET')).toBe(405);
    expect(await status({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBe(202);
    expect(await status(JSON.stringify({ ...ping, pad: 'x'.repeat(3 * 1024 * 1024) }))).toBe(413);
  });
});

describe('access', () => {
  it('needs a valid token, a loopback Host and no foreign Origin', async () => {
    const none = await post(ping, { authorization: '' });
    expect([none.status, none.headers.get('www-authenticate')]).toEqual([401, 'Bearer']);
    expect((await post(ping, { authorization: `Bearer mb_${'x'.repeat(43)}` })).status).toBe(401);
    expect((await post(ping, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await post(ping, { origin: new URL(s.url).origin })).status).toBe(200);
    const { request } = await import('node:http');
    const status = await new Promise((resolve) => {
      const u = new URL(s.url);
      request({ host: u.hostname, port: u.port, path: '/health', headers: { host: 'evil.example' } }, (r) => resolve(r.statusCode)).end();
    });
    expect(status).toBe(403);
    const base = new URL(s.url).origin;
    expect((await fetch(`${base}/health`)).status).toBe(200);
    expect((await fetch(`${base}/_control/status`)).status).toBe(401);
    expect((await fetch(`${base}/_control/shutdown`, { method: 'POST', headers: { authorization: `Bearer ${token}` } })).status).toBe(401);
  });

  it('permission, disabled-tool and token changes apply to the next request', async () => {
    const t = await s.token('limited', '');
    const c = await connect(s.url, t);
    const names = async () => (await c.listTools()).tools.map((x) => x.name);
    expect(await names()).toEqual(['list_available_models', 'get_model_capabilities', 'get_artifact', 'list_workspaces']);
    expect(toolError(await callTool(c, 'generate_text', { prompt: 'x' })).code).toBe('PERMISSION_DENIED');
    await s.ok('client', 'grant', 'limited', 'generate_text', '--yes');
    expect((await callTool(c, 'generate_text', { prompt: 'x' })).isError).toBeFalsy();
    await s.ok('config', 'disable-tool', 'generate_text');
    expect(await names()).not.toContain('generate_text');
    expect(toolError(await callTool(c, 'generate_text', { prompt: 'x' })).message).toContain('disabled');
    await s.ok('config', 'enable-tool', 'generate_text');
    await s.ok('client', 'disable', 'limited');
    await expect(c.listTools()).rejects.toThrow();
  });
});

describe('tools', () => {
  it('saves images, returns them inline and only to their owner', async () => {
    const c = await connect(s.url, token);
    const r = await callTool(c, 'generate_image', { prompt: 'a cat', size: '1024x1024', output_format: 'png' });
    const out = r.structuredContent as { artifact_id: string; file_path: string; size_bytes: number };
    expect(r.structuredContent).toMatchObject({ mime_type: 'image/png', inline: true, usage: { image_count: 1 } });
    expect(readFileSync(out.file_path)).toHaveLength(out.size_bytes);
    expect(Buffer.from(r.content[1]!.data!, 'base64')).toEqual(readFileSync(out.file_path));
    const again = await callTool(c, 'get_artifact', { artifact_id: out.artifact_id, include_content: false });
    expect(again.structuredContent).toMatchObject({ file_path: out.file_path, inline: false });
    expect(again.content).toHaveLength(1);
    const other = await connect(s.url, await s.token('other'));
    expect(toolError(await callTool(other, 'get_artifact', { artifact_id: out.artifact_id })).message).toContain('was not found');
    expect(toolError(await callTool(c, 'generate_image', { prompt: 'x', size: '9x9' })).code).toBe('INVALID_INPUT');
    expect(toolError(await callTool(c, 'generate_image', { prompt: 'x', size: '99x99' })).message).toContain('not supported by gpt-image-1');
    await s.ok('artifact', 'delete', out.artifact_id, '--yes');
    expect(existsSync(out.file_path)).toBe(false);
  });

  it('reviews code, lists models and explains routing problems', async () => {
    const c = await connect(s.url, token);
    const review = await callTool(c, 'review_code', { code: 'let a = 1', language: 'js', focus: ['security'] });
    expect(review.structuredContent).toMatchObject({ parse_status: 'unstructured', summary: null, findings: [] });
    expect((review.structuredContent as { review_text: string }).review_text).toContain('<untrusted_code language="js">');
    const { models } = (await callTool(c, 'list_available_models')).structuredContent as { models: Record<string, unknown>[] };
    expect(models).toContainEqual({
      provider: 'openai',
      model: 'gpt-mock',
      display_name: null,
      capabilities: ['text', 'code-review'],
      default_for: ['code-review', 'text'],
      credential_configured: true,
    });
    const caps = await callTool(c, 'get_model_capabilities', { model: 'gpt-image-1' });
    expect(caps.structuredContent).toMatchObject({ image_parameters: { output_format: ['png', 'jpeg', 'webp'] } });
    const code = async (args: Record<string, unknown>) => toolError(await callTool(c, 'generate_text', { prompt: 'x', ...args })).code;
    expect(await code({ model: 'missing' })).toBe('MODEL_UNAVAILABLE');
    expect(await code({ model: 'gpt-image-1' })).toBe('CAPABILITY_UNSUPPORTED');
    expect(await code({ provider: 'anthropic' })).toBe('MODEL_UNAVAILABLE');
  });

  it('maps provider errors without leaking the provider text', async () => {
    const c = await connect(s.url, token);
    for (const [status, body, code, retryable] of [
      [429, { error: { message: 'slow down' } }, 'RATE_LIMITED', true],
      [429, { error: { code: 'insufficient_quota' } }, 'QUOTA_EXCEEDED', false],
      [400, { error: { message: 'secret detail' } }, 'INVALID_INPUT', false],
      [500, { error: { message: 'secret detail' } }, 'INTERNAL_ERROR', true],
    ] as const) {
      api.failWith = { status, body };
      const before = api.calls.length;
      const e = toolError(await callTool(c, 'generate_text', { prompt: 'x' }));
      expect(e).toMatchObject({ code, retryable });
      expect(e.message).not.toContain('secret detail');
      expect(api.calls.length - before).toBe(1); // possibly billed: never retried
    }
    api.failWith = null;
  });
});

describe('lifecycle', () => {
  const history = async () => s.ok('history', '--limit', '3');

  it('cancels the provider call when the client cancels or disconnects', async () => {
    api.delayMs = 20_000;
    try {
      const c = await connect(s.url, token);
      const abort = new AbortController();
      const calls = api.calls.length;
      const p = c.callTool({ name: 'generate_text', arguments: { prompt: 'slow' } }, { signal: abort.signal }).catch(() => 'gone');
      await until('the provider call', () => api.calls.length > calls);
      const before = api.aborted;
      abort.abort();
      expect(await p).toBe('gone');
      await until('the abort to reach the provider', () => api.aborted > before);
      await until('history', async () => (await history()).includes('cancelled'));

      const net = new AbortController();
      const body = { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'generate_text', arguments: { prompt: 'slow' } } };
      const n = api.calls.length;
      const raw = await fetch(s.url, {
        method: 'POST',
        signal: net.signal,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: '*/*' },
        body: JSON.stringify(body),
      });
      expect(raw.status).toBe(200); // headers arrive before the result
      await until('the provider call', () => api.calls.length > n);
      net.abort();
      await until('the abort to reach the provider', () => api.aborted > before + 1);
    } finally {
      api.delayMs = 0;
    }
  });

  it('queues beyond the concurrency limit and refuses beyond the queue', async () => {
    await s.ok('config', 'set', 'max-concurrency', '1');
    await s.ok('config', 'set', 'queue-size', '1');
    api.delayMs = 400;
    try {
      const c = await connect(s.url, token);
      const all = await Promise.all([1, 2, 3].map((i) => callTool(c, 'generate_text', { prompt: `n${i}` })));
      expect(all.filter((r) => !r.isError)).toHaveLength(2);
      expect(toolError(all.find((r) => r.isError)!)).toMatchObject({ code: 'RATE_LIMITED', retryable: true });
    } finally {
      api.delayMs = 0;
      await s.ok('config', 'set', 'max-concurrency', '2');
      await s.ok('config', 'set', 'queue-size', '8');
    }
  });

  it('limits the request rate per client', async () => {
    const c = await connect(s.url, await s.token('fast'));
    await s.ok('config', 'set', 'rate-limit', '3');
    try {
      const all = [];
      for (let i = 0; i < 5; i++) all.push(await callTool(c, 'list_workspaces'));
      expect(all.map((r) => Boolean(r.isError))).toEqual([false, false, false, true, true]);
    } finally {
      await s.ok('config', 'set', 'rate-limit', '10000');
    }
  });

  it('keeps keys, tokens and prompts out of the logs, and prompts out of history by default', async () => {
    const c = await connect(s.url, token);
    await callTool(c, 'generate_text', { prompt: 'very-private-prompt' });
    const log = readFileSync(path.join(s.dir, 'logs', 'modelbridge.log'), 'utf8') + s.serverErr;
    const db = readFileSync(path.join(s.dir, 'modelbridge.db')).toString('latin1') + readWal();
    for (const secret of [OPENAI_KEY, token]) expect(log + db).not.toContain(secret);
    expect(log + db).not.toContain('very-private-prompt');
  });
  const readWal = () => {
    const f = path.join(s.dir, 'modelbridge.db-wal');
    return existsSync(f) ? readFileSync(f).toString('latin1') : '';
  };
});
