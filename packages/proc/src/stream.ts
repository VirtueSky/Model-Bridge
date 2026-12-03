// Streaming child-process runner for CLI providers (design D2, D4):
// no shell, hidden console, prompt via stdin, line-based stdout, output cap,
// timeout/abort that kills the whole process tree, filtered environment.
import { execFile, spawn, type ChildProcess } from 'node:child_process';

export const DEFAULT_MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
const POSIX_KILL_GRACE_MS = 3000;

/** Environment variables removed before spawning a CLI provider (design D4). */
export const CHILD_ENV_DENYLIST: readonly (string | RegExp)[] = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'OPENAI_API_KEY',
  'CODEX_API_KEY',
  /^MODELBRIDGE_/,
];

/** Copies `base` without denied variables (case-insensitive on Windows) and adds `extra`. */
export function filterEnv(
  base: NodeJS.ProcessEnv,
  extra: Record<string, string> = {},
  deny: readonly (string | RegExp)[] = CHILD_ENV_DENYLIST,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  const ci = platform === 'win32';
  const denied = (k: string) =>
    deny.some((d) =>
      typeof d === 'string' ? (ci ? d.toUpperCase() === k.toUpperCase() : d === k) : d.test(ci ? k.toUpperCase() : k),
    );
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(base)) if (v !== undefined && !denied(k)) out[k] = v;
  return { ...out, ...extra };
}

export type StreamEnd = 'exit' | 'aborted' | 'timeout' | 'output_limit' | 'spawn_error';

export interface StreamResult {
  /** Exit code, or null when killed / never started. */
  code: number | null;
  signal: NodeJS.Signals | null;
  end: StreamEnd;
  stdout: string;
  stderr: string;
  durationMs: number;
  /** Set when `end === 'spawn_error'` (e.g. ENOENT). */
  errorCode?: string;
  pid: number | null;
}

export interface StreamOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  /** Written to stdin, which is then closed. Never put prompts in argv. */
  stdin?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  maxOutputBytes?: number;
  /** Called for every complete stdout line (without the newline). */
  onLine?: (line: string) => void;
  /** Called once the child has a pid (tests use it to check the tree is gone). */
  onSpawn?: (pid: number) => void;
}

/** Kills a process and all its descendants. Never throws. */
export function killTree(child: ChildProcess, platform: NodeJS.Platform = process.platform): void {
  const pid = child.pid;
  if (pid === undefined) return;
  if (platform === 'win32') {
    execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, shell: false }, () => {});
    return;
  }
  const send = (sig: NodeJS.Signals) => {
    try {
      process.kill(-pid, sig); // the child was spawned detached → own process group
    } catch {
      try {
        child.kill(sig);
      } catch {
        /* already gone */
      }
    }
  };
  send('SIGTERM');
  const t = setTimeout(() => send('SIGKILL'), POSIX_KILL_GRACE_MS);
  t.unref();
}

/** Spawns `exe args` (no shell), streams stdout lines, and settles once the process exits or is killed. */
export function runStreaming(exe: string, args: readonly string[], opts: StreamOptions = {}): Promise<StreamResult> {
  const started = Date.now();
  const maxBytes = opts.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  return new Promise((resolve) => {
    let end: StreamEnd | null = null;
    let settled = false;
    let stdout = '';
    let stderr = '';
    let bytes = 0;
    let partial = '';
    let child: ChildProcess;
    const result = (patch: Partial<StreamResult>): StreamResult => ({
      code: null,
      signal: null,
      end: end ?? 'exit',
      stdout,
      stderr,
      durationMs: Date.now() - started,
      pid: child?.pid ?? null,
      ...patch,
    });
    const done = (r: StreamResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      resolve(r);
    };
    const stop = (why: StreamEnd) => {
      if (end) return;
      end = why;
      killTree(child);
    };
    const onAbort = () => stop('aborted');

    if (opts.signal?.aborted) {
      resolve({ code: null, signal: null, end: 'aborted', stdout: '', stderr: '', durationMs: 0, pid: null });
      return;
    }
    try {
      child = spawn(exe, [...args], {
        shell: false,
        windowsHide: true,
        detached: process.platform !== 'win32',
        cwd: opts.cwd,
        env: opts.env ?? process.env,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      resolve({
        code: null,
        signal: null,
        end: 'spawn_error',
        stdout: '',
        stderr: '',
        durationMs: 0,
        errorCode: (err as NodeJS.ErrnoException).code ?? 'SPAWN_FAILED',
        pid: null,
      });
      return;
    }
    const timer = setTimeout(() => stop('timeout'), opts.timeoutMs ?? 2_147_483_647);
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    if (child.pid !== undefined) opts.onSpawn?.(child.pid);

    /** Counts output bytes; returns false once the limit is exceeded. */
    const account = (n: number): boolean => {
      bytes += n;
      if (bytes > maxBytes) stop('output_limit');
      return bytes <= maxBytes;
    };
    child.stdout!.setEncoding('utf8');
    child.stderr!.setEncoding('utf8');
    child.stdout!.on('data', (chunk: string) => {
      if (end === 'output_limit' || !account(Buffer.byteLength(chunk))) return;
      stdout += chunk;
      partial += chunk;
      let nl: number;
      while ((nl = partial.indexOf('\n')) >= 0) {
        const line = partial.slice(0, nl).replace(/\r$/, '');
        partial = partial.slice(nl + 1);
        opts.onLine?.(line);
      }
    });
    child.stderr!.on('data', (chunk: string) => {
      if (end === 'output_limit' || !account(Buffer.byteLength(chunk))) return;
      stderr += chunk;
    });
    child.on('error', (err: NodeJS.ErrnoException) => {
      if (child.pid === undefined) done(result({ end: 'spawn_error', errorCode: err.code ?? 'SPAWN_FAILED' }));
    });
    child.on('close', (code, signal) => {
      if (partial && end !== 'output_limit') opts.onLine?.(partial.replace(/\r$/, ''));
      partial = '';
      done(result({ code, signal }));
    });

    // stdin errors (EPIPE when the child exits early) are not fatal.
    child.stdin!.on('error', () => {});
    if (opts.stdin !== undefined) child.stdin!.end(opts.stdin, 'utf8');
    else child.stdin!.end();
  });
}
