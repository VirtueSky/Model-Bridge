import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { filterEnv, runCommand, runStreaming } from '../src/index.js';

const CHILD = fileURLToPath(new URL('./fixtures/child.cjs', import.meta.url));
const node = process.execPath;

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitDead(pid: number, ms = 5000): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (!alive(pid)) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return !alive(pid);
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'mb-proc-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('runStreaming', () => {
  it('delivers a prompt with shell metacharacters verbatim through stdin, not argv', async () => {
    const marker = path.join(dir, 'pwned');
    const prompt = `"; rm -rf ~ & echo x > "${marker}" \n$(touch ${marker}) \`id\` | more\r\nline 3 ✓`;
    const r = await runStreaming(node, [CHILD, 'echo', '--fixed'], { stdin: prompt, cwd: dir });
    expect(r.end).toBe('exit');
    expect(r.code).toBe(0);
    const out = JSON.parse(r.stdout) as { stdin: string; argv: string[] };
    expect(out.stdin).toBe(prompt);
    expect(out.argv).toEqual(['--fixed']);
    expect(existsSync(marker)).toBe(false);
  });

  it('handles a 100,000 character prompt', async () => {
    const prompt = 'é'.repeat(50_000) + 'a'.repeat(50_000);
    const r = await runStreaming(node, [CHILD, 'echo'], { stdin: prompt });
    expect(r.code).toBe(0);
    expect((JSON.parse(r.stdout) as { stdin: string }).stdin).toBe(prompt);
  });

  it('splits stdout into lines (LF and CRLF, trailing partial line)', async () => {
    const lines: string[] = [];
    const r = await runStreaming(node, [CHILD, 'lines'], { onLine: (l) => lines.push(l) });
    expect(r.code).toBe(0);
    expect(lines).toEqual(['{"a":1}', '{"b":2}', '{"c":3}']);
  });

  it('abort kills the child and its grandchildren', async () => {
    const ac = new AbortController();
    let pids: { child: number; grandchild: number } | null = null;
    const p = runStreaming(node, [CHILD, 'tree'], {
      signal: ac.signal,
      onLine: (l) => {
        pids = JSON.parse(l) as { child: number; grandchild: number };
        ac.abort();
      },
    });
    const r = await p;
    expect(r.end).toBe('aborted');
    expect(pids).not.toBeNull();
    expect(await waitDead(pids!.child)).toBe(true);
    expect(await waitDead(pids!.grandchild)).toBe(true);
  });

  it('times out and kills the process', async () => {
    let pid = 0;
    const r = await runStreaming(node, [CHILD, 'sleep'], { timeoutMs: 300, onSpawn: (p) => (pid = p) });
    expect(r.end).toBe('timeout');
    // POSIX reports the kill as a signal (code null); a force-killed Windows process exits with code 1.
    if (process.platform !== 'win32') expect(r.code).toBeNull();
    expect(await waitDead(pid)).toBe(true);
  });

  it('stops when output exceeds the limit', async () => {
    const r = await runStreaming(node, [CHILD, 'flood'], { maxOutputBytes: 256 * 1024 });
    expect(r.end).toBe('output_limit');
    expect(r.stdout.length).toBeLessThanOrEqual(256 * 1024);
  });

  it('reports exit code and stderr', async () => {
    const r = await runStreaming(node, [CHILD, 'exit', '7']);
    expect(r.end).toBe('exit');
    expect(r.code).toBe(7);
    expect(r.stderr).toContain('bad things');
  });

  it('reports a missing executable as spawn_error', async () => {
    const r = await runStreaming(path.join(dir, 'does-not-exist'), []);
    expect(r.end).toBe('spawn_error');
    expect(r.errorCode).toBe('ENOENT');
  });

  it('does not start when the signal is already aborted', async () => {
    const ac = new AbortController();
    ac.abort();
    const r = await runStreaming(node, [CHILD, 'sleep'], { signal: ac.signal });
    expect(r.end).toBe('aborted');
    expect(r.pid).toBeNull();
  });

  it('child env does not contain denied variables', async () => {
    const env = filterEnv(
      {
        ...process.env,
        ANTHROPIC_API_KEY: 'sk-ant-x',
        ANTHROPIC_AUTH_TOKEN: 't',
        OPENAI_API_KEY: 'sk-x',
        CODEX_API_KEY: 'c',
        MODELBRIDGE_TOKEN: 'mb_x',
        KEEP_ME: '1',
      },
      { MODELBRIDGE_CHILD: '1' },
    );
    const r = await runStreaming(node, [CHILD, 'env'], { env });
    const childEnv = JSON.parse(r.stdout) as Record<string, string>;
    for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'CODEX_API_KEY', 'MODELBRIDGE_TOKEN']) {
      expect(childEnv[k]).toBeUndefined();
    }
    expect(childEnv.KEEP_ME).toBe('1');
    expect(childEnv.MODELBRIDGE_CHILD).toBe('1');
  });
});

describe('filterEnv', () => {
  it('matches names case-insensitively on Windows', () => {
    const env = filterEnv({ openai_api_key: 'x', Path: 'p', ModelBridge_Token: 't' }, {}, undefined, 'win32');
    expect(env).toEqual({ Path: 'p' });
  });
});

describe('runCommand', () => {
  it('runs in the given cwd', async () => {
    const r = await runCommand(node, ['-e', 'process.stdout.write(process.cwd())'], { cwd: dir });
    expect(path.resolve(r.stdout)).toBe(path.resolve(await import('node:fs').then((f) => f.realpathSync(dir))));
  });
});
