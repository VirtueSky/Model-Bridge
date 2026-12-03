import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { KeyringCredentialStore } from '@modelbridge/storage-local';
import { main } from '../src/cli.js';
import type { Io } from '../src/cli-io.js';
import { bootServer, connect, parseToolError, type TestServer } from './helpers.js';

const BIN = fileURLToPath(new URL('../dist/bin.js', import.meta.url));
const run = promisify(execFile);
const KEYRING_SERVICE = `ModelBridge-test-cli-${process.pid}`;
const FAKE_KEY = 'sk-proj-CLITESTKEY0123456789abcdefgh';

let dir: string;
let prevService: string | undefined;

beforeAll(() => {
  prevService = process.env.MODELBRIDGE_KEYRING_SERVICE;
  process.env.MODELBRIDGE_KEYRING_SERVICE = KEYRING_SERVICE;
});
afterAll(async () => {
  for (const p of ['openai', 'anthropic'] as const) await new KeyringCredentialStore(KEYRING_SERVICE).delete(p);
  if (prevService === undefined) delete process.env.MODELBRIDGE_KEYRING_SERVICE;
  else process.env.MODELBRIDGE_KEYRING_SERVICE = prevService;
});
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mb-cli-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

interface Captured extends Io {
  stdout: string[];
  stderr: string[];
}

function captureIo(opts: { secret?: string; confirm?: boolean; interactive?: boolean } = {}): Captured {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    stdout,
    stderr,
    out: (l = '') => stdout.push(l),
    err: (l = '') => stderr.push(l),
    interactive: opts.interactive ?? false,
    readSecret: async () => opts.secret ?? '',
    confirm: async () => opts.confirm ?? false,
  };
}

async function cli(args: string[], io = captureIo()): Promise<{ code: number; out: string; err: string; io: Captured }> {
  const code = await main(['node', 'modelbridge', '--data-dir', dir, ...args], io);
  return { code, out: io.stdout.join('\n'), err: io.stderr.join('\n'), io };
}

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });

const spawnCli = async (args: string[]) => {
  try {
    const r = await run(process.execPath, [BIN, '--data-dir', dir, ...args], { env: process.env, timeout: 60_000 });
    return { code: 0, out: r.stdout, err: r.stderr };
  } catch (e) {
    const err = e as { code?: number; stdout?: string; stderr?: string };
    return { code: err.code ?? 1, out: err.stdout ?? '', err: err.stderr ?? '' };
  }
};

describe('11.2 start / status / stop', () => {
  it('runs in the background after the starting process exits, then stops gracefully', async () => {
    const port = await freePort();
    expect((await spawnCli(['config', 'set', 'port', String(port)])).code).toBe(0);
    const start = await spawnCli(['start']);
    expect(start.code, start.err).toBe(0);
    expect(start.out).toContain(`http://127.0.0.1:${port}/mcp`);
    // The `start` process has exited; the server keeps running.
    const status = await spawnCli(['status']);
    expect(status.out).toMatch(/^running/);
    expect((await fetch(`http://127.0.0.1:${port}/health`)).status).toBe(200);
    const stop = await spawnCli(['stop']);
    expect(stop.out).toContain('ModelBridge stopped.');
    expect((await spawnCli(['status'])).out.trim()).toBe('stopped');
    expect(existsSync(join(dir, 'server.lock'))).toBe(false);
  }, 60_000);

  it('fails with a non-zero exit code and leaves no background server when the port is busy', async () => {
    const blocker = createServer().listen(0, '127.0.0.1');
    await new Promise((r) => blocker.once('listening', r));
    const port = (blocker.address() as { port: number }).port;
    await spawnCli(['config', 'set', 'port', String(port)]);
    const start = await spawnCli(['start', '--timeout', '10']);
    expect(start.code).not.toBe(0);
    expect(start.err).toMatch(/already in use/);
    expect(existsSync(join(dir, 'control.json'))).toBe(false);
    expect((await spawnCli(['status'])).out.trim().startsWith('stopped')).toBe(true);
    blocker.close();
  }, 60_000);

  it('stop reports when nothing is running', async () => {
    expect((await cli(['stop'])).out).toContain('not running');
  });
});

describe('11.3 provider commands', () => {
  it('stores the key in the OS keyring without printing it, lists it masked, and removes it', async () => {
    const set = await cli(['provider', 'set-key', 'openai', '--no-test'], captureIo({ secret: FAKE_KEY }));
    expect(set.code).toBe(0);
    expect(set.out + set.err).not.toContain(FAKE_KEY);
    expect(set.out).toContain('sk-proj-…efgh');
    expect(await new KeyringCredentialStore(KEYRING_SERVICE).get('openai')).toBe(FAKE_KEY);
    const list = await cli(['provider', 'list']);
    expect(list.out).toMatch(/openai\s+yes\s+sk-proj-…efgh/);
    expect(list.out).not.toContain(FAKE_KEY);
    expect((await cli(['provider', 'remove', 'openai'])).code).toBe(1); // needs --yes non-interactively
    expect((await cli(['provider', 'remove', 'openai', '--yes'])).code).toBe(0);
    expect(await new KeyringCredentialStore(KEYRING_SERVICE).get('openai')).toBeNull();
  });

  it('rejects things that are not API keys', async () => {
    const r = await cli(['provider', 'set-key', 'openai', '--no-test'], captureIo({ secret: 'not a key' }));
    expect(r.code).toBe(1);
  });

  it('never accepts the key as a command-line argument and does not echo it', async () => {
    const r = await spawnCli(['provider', 'set-key', 'openai', FAKE_KEY]);
    expect(r.code).not.toBe(0);
    expect(r.out + r.err).not.toContain(FAKE_KEY);
  });
});

describe('11.4 model commands', () => {
  it('adds, enables, assigns capabilities and sets defaults', async () => {
    expect((await cli(['model', 'add', 'openai', 'gpt-image-x', '--cap', 'image-generation', '--no-validate'])).code).toBe(0);
    expect((await cli(['model', 'set-default', 'image-generation', 'openai', 'gpt-image-x'])).err).toMatch(/disabled/);
    expect((await cli(['model', 'enable', 'openai', 'gpt-image-x'])).code).toBe(0);
    expect((await cli(['model', 'set-default', 'image-generation', 'openai', 'gpt-image-x'])).code).toBe(0);
    expect((await cli(['model', 'add', 'anthropic', 'claude-x', '--cap', 'image-generation', '--no-validate'])).err).toMatch(
      /CAPABILITY_UNSUPPORTED/,
    );
    const list = await cli(['model', 'list']);
    expect(list.out).toMatch(/openai\s+gpt-image-x\s+yes\s+image-generation\s+image-generation/);
  });
});

describe('11.5 client commands', () => {
  it('prints the token once with a connection guide and no provider key', async () => {
    const r = await cli(['client', 'add', 'claude-code']);
    expect(r.code).toBe(0);
    const token = /Access token \(shown only once\): (mb_\S+)/.exec(r.out)?.[1];
    expect(token).toBeDefined();
    expect(r.out).toContain('claude mcp add --transport http');
    expect(r.out).toContain('codex mcp add modelbridge');
    expect(r.out).toContain('tool_timeout_sec = 300');
    expect(r.out).not.toMatch(/sk-/);
    const list = await cli(['client', 'list']);
    expect(list.out).toContain('configured (never connected)');
    expect(list.out).not.toContain(token!);
  });

  it('requires confirmation before granting paid tools', async () => {
    await cli(['client', 'add', 'codex']);
    const denied = await cli(['client', 'grant', 'codex', 'review_code']);
    expect(denied.code).toBe(1);
    expect(denied.err).toMatch(/YOUR API credit or subscription quota/);
    const declined = await cli(['client', 'grant', 'codex', 'review_code'], captureIo({ interactive: true, confirm: false }));
    expect(declined.code).toBe(1);
    const ok = await cli(['client', 'grant', 'codex', 'review_code'], captureIo({ interactive: true, confirm: true }));
    expect(ok.code).toBe(0);
    expect(ok.out).toContain('review_code');
    expect((await cli(['client', 'grant', 'codex', 'get_artifact'])).code).toBe(0); // free tool: no confirmation
  });

  it('rotates tokens', async () => {
    const first = /: (mb_\S+)/.exec((await cli(['client', 'add', 'x'])).out)?.[1];
    const rotated = /: (mb_\S+)/.exec((await cli(['client', 'rotate', 'x'])).out)?.[1];
    expect(rotated).toBeDefined();
    expect(rotated).not.toBe(first);
  });
});

describe('11.6 config commands', () => {
  it('validates values and keeps the old value on error', async () => {
    expect((await cli(['config', 'set', 'port', '70000'])).code).toBe(1);
    expect((await cli(['config', 'get', 'port'])).out).toBe('17890');
    const okPort = await cli(['config', 'set', 'port', '17899']);
    expect(okPort.out).toMatch(/Restart the server/);
    expect((await cli(['config', 'set', 'output-dir', join(dir, 'missing')])).code).toBe(1);
    const out = join(dir, 'Ảnh game');
    mkdirSync(out);
    expect((await cli(['config', 'set', 'output-dir', out])).code).toBe(0);
    expect((await cli(['config', 'set', 'timeout-image', '-5'])).code).toBe(1);
    expect((await cli(['config', 'set', 'timeout-image', '600'])).code).toBe(0);
    expect((await cli(['config', 'get', 'timeout-image'])).out).toBe('600');
  });

  it('warns and requires confirmation before storing content', async () => {
    const r = await cli(['config', 'set', 'store-content', 'true']);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/stored/);
    expect((await cli(['config', 'set', 'store-content', 'true', '--yes'])).code).toBe(0);
  });

  it('disables and re-enables tools server-wide', async () => {
    expect((await cli(['config', 'disable-tool', 'review_code'])).out).toContain('review_code');
    expect((await cli(['config', 'enable-tool', 'review_code'])).out).toContain('(none)');
  });
});

describe('11.7 history, artifacts and live permission changes', () => {
  let ts: TestServer | null = null;
  afterEach(async () => {
    await ts?.cleanup();
    ts = null;
  });

  it('a permission revoked via the CLI applies to the running server on the next call', async () => {
    ts = await bootServer({ dir });
    const c = await connect(ts.srv.url, ts.token('codex'));
    expect((await c.callTool({ name: 'generate_text', arguments: { prompt: 'a' } })).isError).toBeFalsy();
    const revoked = await spawnCli(['client', 'revoke', 'codex', 'generate_text']);
    expect(revoked.code, revoked.err).toBe(0);
    const denied = await c.callTool({ name: 'generate_text', arguments: { prompt: 'b' } });
    expect(parseToolError(denied).code).toBe('PERMISSION_DENIED');

    const img = await c.callTool({ name: 'generate_image', arguments: { prompt: 'x' } });
    const artifactId = (img.structuredContent as { artifact_id: string }).artifact_id;
    const history = await spawnCli(['history', '-n', '10']);
    expect(history.out).toContain('generate_text');
    expect(history.out).toContain('PERMISSION_DENIED');
    expect(history.out).not.toContain('echo: a');
    const artifacts = await spawnCli(['artifact', 'list']);
    expect(artifacts.out).toContain(artifactId);
    expect((await spawnCli(['artifact', 'delete', artifactId])).code).not.toBe(0); // needs --yes
    expect((await spawnCli(['artifact', 'delete', artifactId, '--yes'])).code).toBe(0);
    expect(parseToolError(await c.callTool({ name: 'get_artifact', arguments: { artifact_id: artifactId } })).code).toBe(
      'INVALID_INPUT',
    );
    await c.close();
  }, 60_000);
});

describe('add-cli-account-providers 7.1: CLI provider and workspace commands', () => {
  const FAKE = fileURLToPath(new URL('../../../packages/client-integrations/test/fixtures/fake-cli.cjs', import.meta.url));
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const k of ['MODELBRIDGE_CLAUDE_PATH', 'MODELBRIDGE_CODEX_PATH']) {
      saved[k] = process.env[k];
      // Point at nothing so the real CLIs on this machine are never used.
      process.env[k] = join(dir, 'missing', k);
    }
  });
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it('reports a missing CLI with an install hint and refuses API-key commands for CLI providers', async () => {
    const r = await cli(['provider', 'check', 'codex-cli']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/codex-cli\s+no/);
    expect(r.err).toContain('provider set-path codex-cli');
    const setKey = await cli(['provider', 'set-key', 'claude-cli', '--stdin']);
    expect(setKey.code).not.toBe(0);
    expect(setKey.err).toContain('has no API key');
    const bad = await cli(['provider', 'check', 'openai']);
    expect(bad.code).not.toBe(0);
    const list = await cli(['provider', 'list']);
    expect(list.out).toContain('CLI session');
  });

  it.skipIf(process.platform === 'win32')('set-path validates the file and then checks version and login', async () => {
    const notExe = await cli(['provider', 'set-path', 'codex-cli', join(dir, 'nope')]);
    expect(notExe.code).not.toBe(0);
    const rel = await cli(['provider', 'set-path', 'codex-cli', 'codex']);
    expect(rel.err).toContain('absolute');
    const exe = join(dir, 'codex');
    const { writeFileSync, chmodSync } = await import('node:fs');
    writeFileSync(exe, `#!/bin/sh\nFAKE_CLI_SCRIPT_MODE=1 FAKE_CLI_NAME=codex exec "${process.execPath}" "${FAKE}" "$@"\n`);
    chmodSync(exe, 0o755);
    const r = await cli(['provider', 'set-path', 'codex-cli', exe]);
    expect(r.code).toBe(0);
    expect(r.out).toContain('0.171.0');
    expect(r.out).toContain('logged_in');
    const st = await cli(['provider', 'status', 'codex-cli']);
    expect(st.out).toContain(exe);
    const cleared = await cli(['provider', 'set-path', 'codex-cli', '--clear']);
    expect(cleared.out).toContain('path cleared');
  });

  it('adds, lists, renames, allows/denies writes and removes workspaces', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'mb-cli-ws-'));
    const folder = join(outside, 'proj');
    mkdirSync(folder);
    // The data dir itself is refused.
    expect((await cli(['workspace', 'add', dir])).err).toContain('data folder');
    const add = await cli(['workspace', 'add', folder, '--name', 'proj']);
    expect(add.code).toBe(0);
    const id = /(ws_[0-9A-Za-z]+)/.exec(add.out)![1]!;
    expect((await cli(['workspace', 'list'])).out).toMatch(/proj\s+read-only/);
    expect((await cli(['workspace', 'add', folder])).code).not.toBe(0); // duplicate
    expect((await cli(['workspace', 'add', tmpdir().split(/[\\/]/)[0] || '/'])).code).not.toBe(0); // filesystem root
    expect((await cli(['workspace', 'rename', id, 'game'])).out).toContain('"game"');
    const refused = await cli(['workspace', 'allow-write', id], captureIo({ interactive: true, confirm: false }));
    expect(refused.code).not.toBe(0);
    expect((await cli(['workspace', 'list'])).out).toContain('read-only');
    expect((await cli(['workspace', 'allow-write', id, '--yes'])).code).toBe(0);
    expect((await cli(['workspace', 'list'])).out).toContain('ALLOWED');
    expect((await cli(['workspace', 'deny-write', id])).out).toContain('read-only');
    expect((await cli(['workspace', 'remove', id, '--yes'])).code).toBe(0);
    expect(existsSync(folder)).toBe(true);
    expect((await cli(['workspace', 'list'])).out).toContain('No workspaces');
    rmSync(outside, { recursive: true, force: true });
  });
});
