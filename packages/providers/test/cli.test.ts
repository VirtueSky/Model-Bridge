// CLI session providers (change add-cli-account-providers, tasks 5.1–5.3).
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ModelBridgeError } from '@modelbridge/core';
import {
  claudeProfile,
  codexProfile,
  compareVersions,
  createCliAdapter,
  gitChangedFiles,
  gitSnapshot,
  inVerifiedRange,
  type CliProfile,
} from '../src/index.js';

const FIX = (f: string) => readFileSync(fileURLToPath(new URL(`./fixtures/cli/${f}`, import.meta.url)), 'utf8');
const FAKE = fileURLToPath(new URL('../../client-integrations/test/fixtures/fake-cli.cjs', import.meta.url));
const { installFakeCliExe, fakeCliExeEnv } = createRequire(import.meta.url)('../../client-integrations/test/fixtures/fake-cli-exe.cjs') as {
  installFakeCliExe: (binDir: string, name: string) => string;
  fakeCliExeEnv: () => Record<string, string>;
};

let dir: string;
let bin: string;
let log: string;
beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'mb-clip-')));
  bin = path.join(dir, 'bin');
  mkdirSync(bin);
  log = path.join(dir, 'calls.jsonl');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Installs a fake `claude`/`codex` executable into `bin` (same trick as client-integrations tests). */
function installFake(name: 'claude' | 'codex'): string {
  if (process.platform === 'win32') return installFakeCliExe(bin, name);
  const file = path.join(bin, name);
  writeFileSync(file, `#!/bin/sh\nFAKE_CLI_SCRIPT_MODE=1 FAKE_CLI_NAME=${name} exec "${process.execPath}" "${FAKE}" "$@"\n`);
  chmodSync(file, 0o755);
  return file;
}

function fakeEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    PATH: bin,
    ...(process.platform === 'win32' ? fakeCliExeEnv() : {}),
    FAKE_CLI_LOG: log,
    HOME: dir,
    ANTHROPIC_API_KEY: 'sk-ant-should-not-leak-000000',
    OPENAI_API_KEY: 'sk-should-not-leak-0000000000',
    CODEX_API_KEY: 'c',
    MODELBRIDGE_TOKEN: 'mb_x',
    ...extra,
  };
}

const calls = () =>
  existsSync(log)
    ? readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l) as { run?: boolean; argv: string[]; cwd: string; stdin: string; envKeys: string[]; child: string | null })
        .filter((c) => c.run)
    : [];

const err = (p: Promise<unknown>) =>
  p.then(
    () => {
      throw new Error('expected failure');
    },
    (e: unknown) => e as ModelBridgeError,
  );

const signal = () => new AbortController().signal;

describe('profiles parse CLI output (fixtures)', () => {
  it('claude: text and usage (cache creation counts as input)', () => {
    const r = claudeProfile.parseOutput(FIX('claude-ask.json'));
    expect(r).toMatchObject({ text: '4', error: null, changedFiles: null });
    expect(r.usage).toEqual({ inputTokens: 1204, outputTokens: 5, cachedInputTokens: 15000, imageCount: null, source: 'provider' });
    expect(claudeProfile.parseOutput(FIX('claude-delegate-read.json')).text).toMatch(/Secure flag/);
    expect(claudeProfile.parseOutput(FIX('claude-delegate-write.json')).text).toMatch(/off-by-one/);
  });

  it('codex: last agent message, usage and file changes', () => {
    const r = codexProfile.parseOutput(FIX('codex-ask.jsonl'));
    expect(r).toMatchObject({ text: '4', error: null, changedFiles: null });
    expect(r.usage).toMatchObject({ inputTokens: 1200, outputTokens: 300, cachedInputTokens: 1024, source: 'provider' });
    expect(codexProfile.parseOutput(FIX('codex-delegate-read.jsonl')).text).toMatch(/rate-limit/);
    expect(codexProfile.parseOutput(FIX('codex-delegate-write.jsonl')).changedFiles).toEqual([
      '/work/repo/src/pager.ts',
      '/work/repo/test/pager.test.ts',
    ]);
  });

  it('missing usage is unknown, not zero', () => {
    expect(claudeProfile.parseOutput(FIX('claude-no-usage.json')).usage.source).toBe('unknown');
    expect(codexProfile.parseOutput(FIX('codex-no-usage.jsonl')).usage).toMatchObject({ source: 'unknown', inputTokens: null });
  });

  it.each([
    [claudeProfile, 'claude-not-logged-in.json', 'PROVIDER_AUTH_FAILED'],
    [claudeProfile, 'claude-usage-limit.json', 'QUOTA_EXCEEDED'],
    [claudeProfile, 'claude-bad-model.json', 'MODEL_UNAVAILABLE'],
    [codexProfile, 'codex-not-logged-in.jsonl', 'PROVIDER_AUTH_FAILED'],
    [codexProfile, 'codex-usage-limit.jsonl', 'QUOTA_EXCEEDED'],
    [codexProfile, 'codex-bad-model.jsonl', 'MODEL_UNAVAILABLE'],
  ] as [CliProfile, string, string][])('%s maps %s to %s', (profile, file, code) => {
    const r = profile.parseOutput(FIX(file));
    expect(r.text).toBeNull();
    expect(profile.classifyError(r.error!)).toBe(code);
  });

  it('rejects unreadable output', () => {
    expect(() => claudeProfile.parseOutput('hello')).toThrow();
    expect(() => codexProfile.parseOutput('hello\nworld')).toThrow();
  });

  it('parses login status without calling a model', () => {
    expect(claudeProfile.parseAuthStatus({ code: 0, stdout: '{"loggedIn":true}', stderr: '' })).toBe('logged_in');
    expect(claudeProfile.parseAuthStatus({ code: 1, stdout: '{"loggedIn":false}', stderr: '' })).toBe('logged_out');
    expect(claudeProfile.parseAuthStatus({ code: 1, stdout: 'error: unknown command auth', stderr: '' })).toBe('unknown');
    expect(codexProfile.parseAuthStatus({ code: 0, stdout: 'Logged in using ChatGPT', stderr: '' })).toBe('logged_in');
    expect(codexProfile.parseAuthStatus({ code: 1, stdout: '', stderr: 'Not logged in' })).toBe('logged_out');
  });

  it('compares versions against the verified range', () => {
    expect(compareVersions('2.1.292', '2.1.0')).toBe(1);
    expect(inVerifiedRange('2.1.292', claudeProfile.versionRange)).toBe(true);
    expect(inVerifiedRange('3.0.0', claudeProfile.versionRange)).toBe(false);
    expect(inVerifiedRange('0.170.9', codexProfile.versionRange)).toBe(false);
  });
});

describe('argv per mode (5.2)', () => {
  const inv = (mode: 'ask' | 'delegate-read' | 'delegate-write') => ({ mode, model: 'default', cwd: '/ws' });

  it('claude: MCP disabled, tool allowlist per mode, no Bash, no prompt', () => {
    for (const mode of ['ask', 'delegate-read', 'delegate-write'] as const) {
      const a = claudeProfile.buildArgs(inv(mode));
      expect(a).toEqual(expect.arrayContaining(['-p', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}']));
      const tools = a[a.indexOf('--tools') + 1]!;
      expect(tools).not.toMatch(/Bash|PowerShell/);
      if (mode === 'ask') expect(tools).toBe('');
      if (mode === 'delegate-read') expect(tools.split(',')).toEqual(['Read', 'Grep', 'Glob']);
      if (mode === 'delegate-write') {
        expect(tools.split(',')).toEqual(expect.arrayContaining(['Edit', 'Write']));
        expect(a).toEqual(expect.arrayContaining(['--permission-mode', 'acceptEdits']));
      } else {
        expect(tools).not.toMatch(/Edit|Write/);
      }
    }
    expect(claudeProfile.buildArgs(inv('ask'))).not.toContain('--model');
    expect(claudeProfile.buildArgs({ ...inv('ask'), model: 'opus' })).toEqual(expect.arrayContaining(['--model', 'opus']));
  });

  it('codex: MCP disabled, sandbox per mode, workspace cwd, prompt from stdin', () => {
    const read = codexProfile.buildArgs(inv('delegate-read'));
    expect(read).toEqual(expect.arrayContaining(['exec', '--json', '-c', 'mcp_servers={}', '--sandbox', 'read-only', '--cd', '/ws']));
    expect(read.at(-1)).toBe('-');
    expect(codexProfile.buildArgs(inv('ask'))).toEqual(expect.arrayContaining(['--sandbox', 'read-only']));
    expect(codexProfile.buildArgs(inv('delegate-write'))).toEqual(expect.arrayContaining(['--sandbox', 'workspace-write']));
    expect(codexProfile.buildArgs(inv('delegate-write'))).not.toContain('danger-full-access');
    expect(codexProfile.buildArgs({ ...inv('ask'), model: 'gpt-5-codex' })).toEqual(expect.arrayContaining(['-m', 'gpt-5-codex']));
  });
});

describe('createCliAdapter with a fake CLI', () => {
  it('detects version and login state', async () => {
    installFake('codex');
    const a = createCliAdapter(codexProfile, { env: fakeEnv() });
    expect(await a.checkStatus()).toMatchObject({ installed: true, version: '0.171.0', versionSupported: true, authStatus: 'logged_in' });
    const out = createCliAdapter(codexProfile, { env: fakeEnv({ FAKE_CLI_AUTH: 'logged_out' }) });
    expect(await out.checkStatus()).toMatchObject({ authStatus: 'logged_out' });
    expect(await out.testConnection(signal())).toMatchObject({ ok: false, errorCode: 'PROVIDER_AUTH_FAILED' });
  });

  it('reports a missing CLI and honours a configured path', async () => {
    const a = createCliAdapter(claudeProfile, { env: fakeEnv() });
    expect(await a.checkStatus()).toMatchObject({ installed: false });
    expect((await err(a.text!.generateText({ model: 'default', prompt: 'hi' }, signal()))).code).toBe('MODEL_UNAVAILABLE');
    const exe = installFake('claude');
    const other = path.join(dir, 'other');
    mkdirSync(other);
    const moved = path.join(other, path.basename(exe));
    copyFileSync(exe, moved);
    chmodSync(moved, 0o755);
    rmSync(exe);
    const b = createCliAdapter(claudeProfile, { env: fakeEnv(), getConfiguredPath: () => moved });
    expect(await b.checkStatus()).toMatchObject({ installed: true, executablePath: moved, authStatus: 'logged_in' });
  });

  it('ask: prompt only via stdin, empty temp cwd, filtered env, no tools', async () => {
    installFake('claude');
    const prompt = `"; rm -rf ~ & echo pwned\nsecond line`;
    const a = createCliAdapter(claudeProfile, { env: fakeEnv(), tmpRoot: dir });
    const r = await a.text!.generateText({ model: 'sonnet', prompt, system: 'be brief' }, signal());
    expect(r.text).toContain('fake claude reply');
    expect(r.usage).toMatchObject({ inputTokens: 15, outputTokens: 7, cachedInputTokens: 5 });
    const [c] = calls();
    expect(c!.stdin).toContain(prompt);
    expect(c!.stdin).toContain('be brief');
    expect(c!.argv.join(' ')).not.toContain('rm -rf');
    expect(c!.argv.join(' ')).not.toContain('be brief');
    expect(c!.argv).toEqual(expect.arrayContaining(['--tools', '', '--model', 'sonnet', '--strict-mcp-config']));
    expect(path.dirname(c!.cwd)).toBe(dir);
    expect(existsSync(c!.cwd)).toBe(false); // temp dir removed
    for (const k of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'CODEX_API_KEY', 'MODELBRIDGE_TOKEN']) expect(c!.envKeys).not.toContain(k);
    expect(c!.child).toBe('1');
  });

  it('delegate-read runs in the workspace with read-only flags', async () => {
    installFake('codex');
    const ws = path.join(dir, 'ws');
    mkdirSync(ws);
    const a = createCliAdapter(codexProfile, { env: fakeEnv() });
    const r = await a.agent!.runTask({ mode: 'delegate-read', cwd: ws, task: 'review', model: 'default' }, signal());
    expect(r).toMatchObject({ changedFiles: null, usage: { inputTokens: 1200, outputTokens: 300 } });
    const [c] = calls();
    expect(c!.cwd).toBe(ws);
    expect(c!.argv).toEqual(expect.arrayContaining(['--sandbox', 'read-only', '--cd', ws]));
    expect(c!.stdin).toBe('review');
  });

  it('delegate-write lists changed files from CLI events (codex) and from git (claude)', async () => {
    installFake('codex');
    installFake('claude');
    const ws = path.join(dir, 'ws');
    mkdirSync(ws);
    const codex = createCliAdapter(codexProfile, { env: fakeEnv() });
    expect((await codex.agent!.runTask({ mode: 'delegate-write', cwd: ws, task: 'fix', model: 'default' }, signal())).changedFiles).toEqual([
      'fixed.txt',
    ]);
    rmSync(path.join(ws, 'fixed.txt'));
    execFileSync('git', ['init', '-q', ws]);
    const claude = createCliAdapter(claudeProfile, { env: fakeEnv() });
    const r = await claude.agent!.runTask({ mode: 'delegate-write', cwd: ws, task: 'fix', model: 'default' }, signal());
    expect(r.changedFiles).toEqual(['fixed.txt']);
    expect(calls().at(-1)!.argv).toEqual(expect.arrayContaining(['--permission-mode', 'acceptEdits']));
  });

  it.each([
    ['auth', 'PROVIDER_AUTH_FAILED'],
    ['quota', 'QUOTA_EXCEEDED'],
    ['garbage', 'INTERNAL_ERROR'],
    ['crash', 'INTERNAL_ERROR'],
  ])('maps fake %s failure to %s with a redacted message', async (behavior, code) => {
    for (const [name, profile] of [
      ['claude', claudeProfile],
      ['codex', codexProfile],
    ] as const) {
      installFake(name);
      let authFailed = 0;
      const a = createCliAdapter(profile, { env: fakeEnv({ FAKE_CLI_BEHAVIOR: behavior }), home: homedir(), onAuthFailed: () => authFailed++ });
      const e = await err(a.text!.generateText({ model: 'default', prompt: 'hi' }, signal()));
      expect(e.code).toBe(code);
      expect(e.message).not.toContain(homedir());
      expect(e.message).not.toContain('this is not json');
      expect(authFailed).toBe(code === 'PROVIDER_AUTH_FAILED' ? 1 : 0);
    }
  });

  it('abort kills the CLI process tree', async () => {
    installFake('codex');
    const a = createCliAdapter(codexProfile, { env: fakeEnv({ FAKE_CLI_BEHAVIOR: 'sleep' }) });
    const ac = new AbortController();
    const p = a.text!.generateText({ model: 'default', prompt: 'hi' }, ac.signal);
    await new Promise((r) => setTimeout(r, 500));
    ac.abort();
    const e = await err(p);
    expect(e).toMatchObject({ kind: 'abort' });
  });

  it('lists default plus verified aliases without calling a model', async () => {
    const a = createCliAdapter(claudeProfile, { env: fakeEnv() });
    expect((await a.listModels(signal())).map((m) => m.modelId)).toEqual(['default', 'sonnet', 'opus', 'haiku']);
    expect(await a.validateModel('opus', signal())).toBe(true);
    expect(await a.validateModel('my-custom', signal())).toBe(false);
    expect(calls()).toEqual([]);
  });
});

describe('git changed files (5.3)', () => {
  it('reports files changed during the run, ignoring ones already dirty and unchanged', async () => {
    const ws = path.join(dir, 'repo');
    mkdirSync(ws);
    execFileSync('git', ['init', '-q', ws]);
    writeFileSync(path.join(ws, 'a.txt'), 'a');
    writeFileSync(path.join(ws, 'b.txt'), 'b');
    execFileSync('git', ['-C', ws, 'add', '.']);
    execFileSync('git', ['-C', ws, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init']);
    writeFileSync(path.join(ws, 'dirty.txt'), 'already here');
    const before = (await gitSnapshot(ws))!;
    writeFileSync(path.join(ws, 'a.txt'), 'changed');
    rmSync(path.join(ws, 'b.txt'));
    mkdirSync(path.join(ws, 'src'));
    writeFileSync(path.join(ws, 'src', 'new file.ts'), 'x');
    expect(await gitChangedFiles(ws, before)).toEqual(['a.txt', 'b.txt', 'src/new file.ts']);
  });

  it('returns null outside a git repository', async () => {
    const plain = path.join(dir, 'plain');
    mkdirSync(plain);
    expect(await gitSnapshot(plain)).toBeNull();
  });
});
