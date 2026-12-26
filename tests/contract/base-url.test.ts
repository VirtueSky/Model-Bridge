// API keys of a proxy or gateway: each key goes to its own server only.
import { createServer, type Server } from 'node:http';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { OPENAI_KEY, Sandbox, callTool, connect, mockApi, toolError, type MockApi } from './helpers.js';

const PROXY_KEY = 'pk-proxy-0123456789abcdefgh';
const ANTHROPIC_KEY = 'sk-ant-TESTKEY0123456789abcdef';

interface Proxy {
  url: string;
  calls: { route: string; auth: string; xApiKey: string }[];
  /** Whether it has GET /v1/models. */
  lists: boolean;
  redirectTo: string | null;
  close(): void;
}

/** Speaks /v1/messages and /v1/chat/completions, but not OpenAI's /v1/responses. */
async function startProxy(): Promise<Proxy> {
  const p: Omit<Proxy, 'url' | 'close'> = { calls: [], lists: true, redirectTo: null };
  const server: Server = createServer((req, res) => {
    req.resume().on('end', () => {
      const auth = req.headers.authorization ?? '';
      p.calls.push({ route: `${req.method} ${req.url}`, auth, xApiKey: String(req.headers['x-api-key'] ?? '') });
      const send = (status: number, body: unknown, headers = {}) => {
        res.writeHead(status, { 'content-type': 'application/json', ...headers });
        res.end(JSON.stringify(body));
      };
      if (p.redirectTo) return send(307, {}, { location: p.redirectTo + req.url });
      if (auth !== `Bearer ${PROXY_KEY}`) return send(401, { error: { message: 'bad key' } });
      switch (`${req.method} ${req.url}`) {
        case 'GET /team/v1/models':
          return p.lists ? send(200, { object: 'list', data: [{ id: 'proxy-claude' }] }) : send(404, {});
        case 'POST /team/v1/messages':
          return send(200, { content: [{ type: 'text', text: 'from messages' }], stop_reason: 'end_turn' });
        case 'POST /team/v1/chat/completions':
          return send(200, {
            choices: [{ message: { content: 'from chat' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 5, completion_tokens: 3 },
          });
      }
      return send(404, {});
    });
  });
  const port = await new Promise<number>((r) => server.listen(0, '127.0.0.1', () => r((server.address() as { port: number }).port)));
  return Object.assign(p, {
    url: `http://127.0.0.1:${port}/team`,
    close: () => (server.closeAllConnections(), void server.close()),
  });
}

let s: Sandbox;
let api: MockApi;
let proxy: Proxy;
beforeEach(async () => {
  s = new Sandbox();
  api = await mockApi();
  proxy = await startProxy();
  s.useApi(api);
});
afterEach(async () => {
  await s.cleanup();
  await api.close();
  proxy.close();
});

const setKey = (provider: string, key: string, ...args: string[]) =>
  s.run(['provider', 'set-key', provider, '--stdin', ...args], { input: key });

it('uses a proxy for Anthropic, and switches to the official key and back in a running server', async () => {
  const set = await setKey('anthropic', PROXY_KEY, '--base-url', `${proxy.url}/v1/messages`);
  expect(set.out).toContain(`It is sent to ${proxy.url}\n`);
  expect(set.out).toContain('Connection test: OK');
  expect(await s.ok('provider', 'list')).toMatch(/anthropic\s+yes\s+pk-…efgh @ http:\/\/127/);
  await s.ok('model', 'add', 'anthropic', 'proxy-claude', '--cap', 'text', '--enable');
  await s.ok('model', 'add', 'anthropic', 'claude-mock', '--cap', 'text', '--enable'); // not listed: allowed, not verified
  await s.ok('model', 'set-default', 'text', 'anthropic', 'claude-mock');

  const c = await connect(await s.serve(), await s.token('c'));
  const ask = async () => JSON.stringify(await callTool(c, 'generate_text', { prompt: 'hi' }));
  expect(await ask()).toContain('from messages');
  expect(proxy.calls.at(-1)).toEqual({ route: 'POST /team/v1/messages', auth: `Bearer ${PROXY_KEY}`, xApiKey: PROXY_KEY });
  expect(api.calls).toHaveLength(0);

  // The server cached the proxy key; neither key may reach the other server.
  await setKey('anthropic', ANTHROPIC_KEY);
  const before = proxy.calls.length;
  expect(await ask()).toContain('claude: hi');
  expect(proxy.calls).toHaveLength(before);
  await setKey('anthropic', PROXY_KEY, '--base-url', proxy.url);
  expect(await ask()).toContain('from messages');
  expect(new Set(api.calls.map((x) => x.key))).toEqual(new Set([ANTHROPIC_KEY]));
  expect(new Set(proxy.calls.map((x) => x.xApiKey))).toEqual(new Set([PROXY_KEY]));
  await c.close();
});

it('falls back to chat completions on an OpenAI-compatible proxy', async () => {
  expect((await setKey('openai', PROXY_KEY, '--base-url', proxy.url)).out).toContain('Connection test: OK');
  await s.ok('model', 'add', 'openai', 'proxy-claude', '--cap', 'text', '--enable');
  await s.ok('model', 'set-default', 'text', 'openai', 'proxy-claude');
  const c = await connect(await s.serve(), await s.token('c'));
  const r = await callTool(c, 'generate_text', { prompt: 'hi' });
  expect(JSON.stringify(r)).toContain('from chat');
  expect(proxy.calls.slice(-2).map((x) => x.route)).toEqual(['POST /team/v1/responses', 'POST /team/v1/chat/completions']);
  expect(await s.ok('history')).toMatch(/5.*3/);
  await c.close();
});

it('works without a model list, and never follows a redirect with the key', async () => {
  proxy.lists = false;
  const set = await setKey('anthropic', PROXY_KEY, '--base-url', proxy.url);
  expect(set.code).toBe(0);
  expect(set.out).toContain('does not list its models');
  await s.ok('model', 'add', 'anthropic', 'any-name', '--cap', 'text', '--enable');
  await s.ok('model', 'set-default', 'text', 'anthropic', 'any-name');
  const c = await connect(await s.serve(), await s.token('c'));
  expect(JSON.stringify(await callTool(c, 'generate_text', { prompt: 'hi' }))).toContain('from messages');
  proxy.redirectTo = api.url;
  expect(toolError(await callTool(c, 'generate_text', { prompt: 'hi' })).message).toContain('redirect');
  expect(api.calls).toHaveLength(0);
  await c.close();
});

it('refuses unusable addresses and stores nothing', async () => {
  for (const url of ['ftp://x.example', 'https://user:pw@x.example', 'https://api.openai.com/v1'])
    expect((await setKey('anthropic', PROXY_KEY, '--base-url', url)).code, url).toBe(1);
  expect(await s.ok('provider', 'list')).toMatch(/anthropic\s+yes\s+not set/);
  // The provider's own address is the same as none.
  await setKey('openai', OPENAI_KEY, '--base-url', 'https://api.openai.com/v1');
  expect(await s.ok('provider', 'list')).toMatch(/openai\s+yes\s+sk-proj-…fXYZ\s+ok/);
});
