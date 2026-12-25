// Claude Code / Codex as providers, with fake CLIs.
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { Sandbox, alive, callTool, connect, git, toolError, until } from './helpers.js';

let s: Sandbox;
let project: string;
beforeEach(async () => {
  s = new Sandbox(['claude', 'codex']);
  project = path.join(s.root, 'projects', 'game');
  mkdirSync(project, { recursive: true });
  for (const p of ['claude-cli', 'codex-cli']) {
    await s.ok('model', 'refresh', p);
    await s.ok('model', 'enable', p, 'default');
    await s.ok('model', 'set-default', 'text', p, 'default', '--scope', p);
  }
});
afterEach(() => s.cleanup());

it('asks both agents without files, tools, keys or MCP servers, and never sends the prompt in argv', async () => {
  s.env.ANTHROPIC_API_KEY = 'x';
  const token = await s.token('c');
  const c = await connect(await s.serve(), token);
  const r = await callTool(c, 'ask_claude', { prompt: 'why & how "?"', system: 'short' });
  expect(r.structuredContent).toMatchObject({ provider: 'claude-cli', model: 'default', usage: { input_tokens: 15, output_tokens: 7 } });
  const x = await callTool(c, 'ask_codex', { prompt: 'why' });
  expect(x.structuredContent).toMatchObject({ provider: 'codex-cli', text: 'fake codex reply: why' });
  const [claude, codex] = s.calls();
  expect(claude!.stdin).toBe('<system_instructions>\nshort\n</system_instructions>\n\nwhy & how "?"');
  expect(claude!.argv).toEqual(expect.arrayContaining(['--strict-mcp-config', '--tools', '']));
  expect(JSON.stringify([claude!.argv, codex!.argv])).not.toContain('why');
  expect(claude!.envKeys.filter((k) => /ANTHROPIC|MODELBRIDGE_/.test(k))).toEqual(['MODELBRIDGE_CHILD']);
  expect(claude!.cwd).toContain('mb-ask-');
  await until('the scratch folder to go', () => !readdirSync(path.dirname(claude!.cwd)).includes(path.basename(claude!.cwd)));
  expect(await s.ok('history')).toMatch(/ask_codex\s+codex-cli\/default\s+completed/);
});

it('delegates inside registered workspaces only, writes only when allowed, and reports changed files', async () => {
  git(project, 'init', '-q');
  const id = /ws_\w+/.exec(await s.ok('workspace', 'add', project))![0];
  if (process.platform === 'win32') s.env.PATH += `;${path.dirname(whereGit())}`;
  const c = await connect(await (await s.serve(), s.url), await s.token('c'));
  const run = (args: Record<string, unknown>) => callTool(c, 'delegate_task', { agent: 'claude', workspace_id: id, task: 'fix', ...args });
  expect(JSON.stringify((await callTool(c, 'list_workspaces')).structuredContent)).not.toContain('projects');
  expect((await run({})).structuredContent).toMatchObject({ mode: 'read', changed_files: null });
  expect(toolError(await run({ mode: 'write' })).code).toBe('PERMISSION_DENIED');
  expect(toolError(await run({ workspace_id: project })).code).toBe('INVALID_INPUT');
  await s.ok('workspace', 'allow-write', id, '--yes');
  expect((await run({ mode: 'write' })).structuredContent).toMatchObject({ changed_files: ['fixed.txt'] });
  expect((await run({ mode: 'write', agent: 'codex' })).structuredContent).toMatchObject({ changed_files: ['fixed.txt'] });
  expect(s.calls().every((x) => x.cwd === project)).toBe(true);
  expect(readFileSync(path.join(project, 'fixed.txt'), 'utf8')).toBe('fixed\n');
});

it('explains a logged-out or limited CLI', async () => {
  s.env.FAKE_CLI_BEHAVIOR = 'quota';
  const c = await connect(await s.serve(), await s.token('c'));
  expect(toolError(await callTool(c, 'ask_claude', { prompt: 'x' })).code).toBe('QUOTA_EXCEEDED');
  expect(toolError(await callTool(c, 'ask_codex', { prompt: 'x' })).code).toBe('QUOTA_EXCEEDED');
});

it('kills the whole CLI process tree when the client cancels', async () => {
  s.env.FAKE_CLI_BEHAVIOR = 'sleep';
  const c = await connect(await s.serve(), await s.token('c'));
  const abort = new AbortController();
  const p = c.callTool({ name: 'ask_codex', arguments: { prompt: 'x' } }, { signal: abort.signal }).catch(() => 'gone');
  await until('the CLI to run', () => s.calls().length > 0);
  const { pid } = s.calls()[0]!;
  expect(alive(pid)).toBe(true);
  abort.abort();
  expect(await p).toBe('gone');
  await until('the CLI to die', () => !alive(pid));
});

function whereGit(): string {
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    try {
      if (readdirSync(dir).includes('git.exe')) return path.join(dir, 'git.exe');
    } catch {
      /* missing PATH entry */
    }
  }
  throw new Error('git not found');
}
