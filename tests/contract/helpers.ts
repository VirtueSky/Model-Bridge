// Black-box tests of the real command-line executable: official MCP client, a
// mock OpenAI/Anthropic server and fake Claude Code / Codex CLIs. No network,
// no cost, and never the developer's own data, keys or logins.
import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

const here = path.dirname(fileURLToPath(import.meta.url));
const win = process.platform === 'win32';
const mac = process.platform === 'darwin';
export const EXE = path.resolve(here, '../../target/debug', win ? 'modelbridge-cli.exe' : 'modelbridge-cli');
export const OPENAI_KEY = 'sk-proj-TESTKEY0123456789abcdefXYZ';
export const OPENAI_KEY_2 = 'sk-proj-SECONDKEY0123456789abcXYZ';
export const ALL_TOOLS = 'all';

const { installFakeCliExe, fakeCliExeEnv } = createRequire(import.meta.url)('./fake-cli-exe.cjs') as {
  installFakeCliExe(dir: string, name: string): string;
  fakeCliExeEnv(): Record<string, string>;
};

export interface Result {
  code: number;
  out: string;
  err: string;
}

export interface MockApi {
  url: string;
  /** Requests received, in order. */
  calls: { path: string; key: string; body: Record<string, unknown> }[];
  /** Generation waits this long. */
  delayMs: number;
  /** Next status to answer with, instead of a success. */
  failWith: { status: number; body: unknown } | null;
  /** Generation requests the client gave up on. */
  aborted: number;
  close(): Promise<void>;
}

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

export async function mockApi(): Promise<MockApi> {
  const state: Omit<MockApi, 'url' | 'close'> = { calls: [], delayMs: 0, failWith: null, aborted: 0 };
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      void (async () => {
        const text = Buffer.concat(chunks).toString('utf8');
        const body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
        const key = String(req.headers['x-api-key'] ?? req.headers.authorization ?? '').replace('Bearer ', '');
        const url = new URL(req.url ?? '/', 'http://x');
        state.calls.push({ path: url.pathname, key, body });
        const send = (status: number, value: unknown) => {
          res.writeHead(status, { 'content-type': 'application/json' });
          res.end(JSON.stringify(value));
        };
        if (/BAD/.test(key)) return send(401, { error: { message: `Incorrect API key ${key}`, code: 'invalid_api_key' } });
        if (state.failWith) return send(state.failWith.status, state.failWith.body);
        if (req.method === 'POST' && state.delayMs) {
          let gone = false;
          res.on('close', () => {
            if (!res.writableFinished) {
              gone = true;
              state.aborted++;
            }
          });
          await new Promise((r) => setTimeout(r, state.delayMs));
          if (gone) return;
        }
        const usage = { input_tokens: 11, output_tokens: 7, input_tokens_details: { cached_tokens: 2 }, cache_read_input_tokens: 3 };
        switch (url.pathname) {
          case '/v1/models':
            return send(200, { data: [{ id: 'gpt-mock' }, { id: 'gpt-image-1' }, { id: 'claude-mock', display_name: 'Claude' }] });
          case '/v1/responses': {
            const content = [{ type: 'output_text', text: `echo: ${String(body.input).slice(0, 200)}` }];
            return send(200, { status: 'completed', output: [{ type: 'message', content }], usage });
          }
          case '/v1/messages': {
            const messages = body.messages as { content: string }[];
            return send(200, { content: [{ type: 'text', text: `claude: ${messages[0]!.content}` }], stop_reason: 'end_turn', usage });
          }
          case '/v1/images/generations':
            return send(200, { data: [{ b64_json: PNG }], output_format: 'png', usage });
        }
        const known = ['/v1/models/gpt-mock', '/v1/models/gpt-image-1', '/v1/models/claude-mock'];
        return known.includes(url.pathname) ? send(200, { id: 'x' }) : send(404, { error: { message: 'not found' } });
      })();
    });
  });
  const port = await new Promise<number>((r) => server.listen(0, '127.0.0.1', () => r((server.address() as { port: number }).port)));
  return Object.assign(state, {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r()))),
  });
}

/** One throwaway ModelBridge installation. */
export class Sandbox {
  readonly root = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'mb-ct-')));
  readonly dir = path.join(this.root, 'data');
  readonly bin = path.join(this.root, 'bin');
  readonly log = path.join(this.root, 'calls.jsonl');
  readonly service = `ModelBridge-test-${process.pid}-${Math.random().toString(36).slice(2)}`;
  private readonly keychain = path.join(this.root, 'Library/Keychains/login.keychain-db');
  readonly env: Record<string, string>;
  private server: ChildProcess | null = null;
  url = '';
  serverErr = '';

  constructor(clis: readonly ('claude' | 'codex')[] = []) {
    mkdirSync(this.bin);
    mkdirSync(this.dir);
    for (const name of clis) {
      if (win) installFakeCliExe(this.bin, name);
      else {
        const f = path.join(this.bin, name);
        const script = path.join(here, 'fake-cli.cjs');
        writeFileSync(f, `#!/bin/sh\nFAKE_CLI_SCRIPT_MODE=1 FAKE_CLI_NAME=${name} exec "${process.execPath}" "${script}" "$@"\n`);
        chmodSync(f, 0o755);
      }
    }
    const git = win ? '' : ':/usr/bin:/bin';
    this.env = {
      PATH: `${this.bin}${git}`,
      HOME: this.root,
      USERPROFILE: this.root,
      SystemRoot: process.env.SystemRoot ?? '',
      TEMP: process.env.TEMP ?? tmpdir(),
      TMP: process.env.TMP ?? tmpdir(),
      ...(win && clis.length ? fakeCliExeEnv() : {}),
      FAKE_CLI_LOG: this.log,
      MODELBRIDGE_HOME: this.dir,
      MODELBRIDGE_KEYRING_SERVICE: this.service,
      MODELBRIDGE_E2E: '1',
    };
    // macOS looks for the default keychain under HOME, so this one needs its own.
    if (mac) {
      mkdirSync(path.dirname(this.keychain), { recursive: true });
      mkdirSync(path.join(this.root, 'Library/Preferences'), { recursive: true });
      this.security('create-keychain', '-p', '', this.keychain);
      this.security('set-keychain-settings', this.keychain); // no auto-lock
    }
  }

  private security(...args: string[]): void {
    execFileSync('/usr/bin/security', args, { env: this.env, timeout: 20_000 });
  }

  useApi(api: MockApi): void {
    this.env.MODELBRIDGE_TEST_OPENAI_BASE_URL = `${api.url}/v1`;
    this.env.MODELBRIDGE_TEST_ANTHROPIC_BASE_URL = api.url;
  }

  run(args: string[], opts: { input?: string; env?: Record<string, string> } = {}): Promise<Result> {
    return new Promise((resolve) => {
      const child = execFile(EXE, args, { env: { ...this.env, ...opts.env }, timeout: 40_000 }, (err, out, stderr) => {
        const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
        resolve({ code, out, err: stderr });
      });
      child.stdin!.end(opts.input ?? '');
    });
  }

  /** Runs a command that must succeed; returns stdout. */
  async ok(...args: string[]): Promise<string> {
    const r = await this.run(args);
    if (r.code !== 0) throw new Error(`modelbridge ${args.join(' ')}: ${r.code}\n${r.out}${r.err}`);
    return r.out;
  }

  async serve(): Promise<string> {
    const child = spawn(EXE, ['serve', '--port', '0'], { env: this.env, stdio: ['ignore', 'pipe', 'pipe'] });
    this.server = child;
    child.stderr.on('data', (d: Buffer) => (this.serverErr += d.toString()));
    this.url = await new Promise<string>((resolve, reject) => {
      let out = '';
      child.stdout.on('data', (d: Buffer) => {
        out += d.toString();
        const m = /running at (\S+)/.exec(out);
        if (m) resolve(m[1]!);
      });
      child.once('exit', (c) => reject(new Error(`serve exited with ${c}: ${this.serverErr}`)));
    });
    return this.url;
  }

  get pid(): number {
    return this.server!.pid!;
  }

  async token(name: string, tools: string = ALL_TOOLS): Promise<string> {
    const out = await this.ok('client', 'add', name, '--yes', ...(tools ? ['--grant', tools] : []));
    return /once\): (mb_\S+)/.exec(out)![1]!;
  }

  /** Text and image defaults on the mock API. */
  async withOpenAI(api: MockApi): Promise<void> {
    this.useApi(api);
    const out = path.join(this.root, 'out put');
    mkdirSync(out);
    const set = await this.run(['provider', 'set-key', 'openai', '--stdin', '--no-test'], { input: OPENAI_KEY });
    if (set.code !== 0) throw new Error(set.err);
    await this.ok('model', 'add', 'openai', 'gpt-mock', '--cap', 'text,code-review', '--enable', '--no-validate');
    await this.ok('model', 'add', 'openai', 'gpt-image-1', '--cap', 'image-generation', '--enable', '--no-validate');
    await this.ok('model', 'set-default', 'text', 'openai', 'gpt-mock');
    await this.ok('model', 'set-default', 'code-review', 'openai', 'gpt-mock');
    await this.ok('model', 'set-default', 'image-generation', 'openai', 'gpt-image-1');
    await this.ok('config', 'set', 'output-dir', out);
  }

  /** Runs recorded by the fake CLIs. */
  calls(): { name: string; argv: string[]; cwd: string; stdin: string; configDir: string; envKeys: string[]; pid: number }[] {
    if (!existsSync(this.log)) return [];
    const lines = readFileSync(this.log, 'utf8').trim().split('\n');
    return lines.map((l) => JSON.parse(l) as { run?: boolean } & ReturnType<Sandbox['calls']>[number]).filter((c) => c.run);
  }

  async cleanup(): Promise<void> {
    if (this.server && this.server.exitCode === null) {
      const gone = new Promise((r) => this.server!.once('exit', r));
      await this.run(['stop']);
      await Promise.race([gone, new Promise((r) => setTimeout(r, 5000))]);
      this.server.kill();
    }
    for (const p of ['openai', 'anthropic']) await this.run(['provider', 'remove', p, '--yes']);
    if (mac) this.security('delete-keychain', this.keychain);
    rmSync(this.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

export type Era = 'legacy' | 'modern';

export async function connect(url: string, token: string, era: Era = 'legacy'): Promise<Client> {
  const mode = era === 'modern' ? { mode: { pin: '2026-07-28' } } : { mode: 'legacy' as const };
  const client = new Client({ name: 'test-client', version: '1.0.0' }, { versionNegotiation: mode as never });
  const headers = { Authorization: `Bearer ${token}` };
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }));
  return client;
}

export interface Called {
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  content: { type: string; text?: string; data?: string; mimeType?: string }[];
}
export const callTool = async (c: Client, name: string, args: Record<string, unknown> = {}): Promise<Called> =>
  (await c.callTool({ name, arguments: args })) as unknown as Called;
export const toolError = (r: Called) =>
  JSON.parse(r.content[0]!.text!) as { code: string; message: string; retryable: boolean; request_id: string | null };

export const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

export async function until(what: string, cond: () => boolean | Promise<boolean>, ms = 8000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 30));
  }
}

export const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' });
