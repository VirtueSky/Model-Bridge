// Shared helpers: secret masking, shell-free command execution, executable
// lookup without spawning `.cmd` files, atomic writes and config backups.
import { execFile } from 'node:child_process';
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const TOKEN_RE = /mb_[A-Za-z0-9_-]{43}/g;
const BEARER_RE = /(Bearer\s+)(\S+)/gi;

/** `mb_abc…WXYZ` style mask that keeps only the last 4 characters. */
export function maskToken(token: string): string {
  return token.length <= 8 ? '••••' : `${token.slice(0, 3)}…${token.slice(-4)}`;
}

/** Removes tokens (known values, any `mb_` token, any bearer credential) from text. */
export function sanitize(text: string, secrets: readonly string[] = []): string {
  let out = text;
  for (const s of secrets) if (s) out = out.split(s).join(maskToken(s));
  return out
    .replace(TOKEN_RE, (t) => maskToken(t))
    .replace(BEARER_RE, (_m, p: string, v: string) => `${p}${v.includes('…') ? v : maskToken(v)}`);
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface Runner {
  (
    executable: string,
    args: string[],
    opts?: { timeoutMs?: number; env?: NodeJS.ProcessEnv },
  ): Promise<RunResult>;
}

/** Runs an executable with an argv array — never through a shell — with a timeout. */
export const runCommand: Runner = (executable, args, opts = {}) =>
  new Promise((resolve) => {
    execFile(
      executable,
      args,
      {
        shell: false,
        windowsHide: true,
        timeout: opts.timeoutMs ?? 20_000,
        maxBuffer: 4 * 1024 * 1024,
        env: opts.env ?? process.env,
        encoding: 'utf8',
      },
      (err, stdout, stderr) => {
        const code = err
          ? typeof (err as { code?: unknown }).code === 'number'
            ? (err as { code: number }).code
            : 1
          : 0;
        resolve({
          code,
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? '') || (err && code === 1 && !stdout ? err.message : ''),
        });
      },
    );
  });

export interface Env {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  home: string;
}

function isExecutableFile(p: string, platform: NodeJS.Platform): boolean {
  try {
    if (!statSync(p).isFile()) return false;
    if (platform !== 'win32') accessSync(p, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Finds an executable on PATH. On Windows only real `.exe` files are returned:
 * Node refuses to spawn `.cmd` without a shell, and we never use a shell.
 * `npmShim` resolves an npm `.cmd` shim to the native binary it wraps.
 */
export function findExecutable(
  name: string,
  e: Env,
  npmShim?: (shimDir: string) => string | null,
): string | null {
  const dirs = (e.env.PATH ?? e.env.Path ?? '').split(e.platform === 'win32' ? ';' : ':').filter(Boolean);
  for (const dir of dirs) {
    if (e.platform === 'win32') {
      const exe = path.win32.join(dir, `${name}.exe`);
      if (isExecutableFile(exe, e.platform)) return exe;
      if (npmShim && existsSync(path.win32.join(dir, `${name}.cmd`))) {
        const resolved = npmShim(dir);
        if (resolved && isExecutableFile(resolved, e.platform)) return resolved;
      }
    } else {
      const p = path.posix.join(dir, name);
      if (isExecutableFile(p, e.platform)) return p;
    }
  }
  return null;
}

export async function readTextIfExists(file: string): Promise<string | null> {
  try {
    return await readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

/** Writes via a temp file in the same directory then renames (atomic on the same volume). */
export function writeFileAtomic(file: string, content: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.mb-${process.pid}-${Date.now()}.tmp`);
  try {
    writeFileSync(tmp, content, { encoding: 'utf8', flag: 'wx' });
    renameSync(tmp, file);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

/**
 * Timestamped backups under `<dataDir>/integration-backups/<client>/`, newest
 * kept (default 10). A backup of "no file" is recorded as a `.absent` marker so
 * restore can delete a file the app created.
 */
export class BackupStore {
  constructor(
    private readonly root: string,
    private readonly keep = 10,
  ) {}

  private dir(client: string): string {
    return path.join(this.root, client);
  }

  list(client: string): string[] {
    try {
      return readdirSync(this.dir(client))
        .filter((f) => /^\d{8}T\d{9}Z-\d+\./.test(f))
        .sort()
        .map((f) => path.join(this.dir(client), f));
    } catch {
      return [];
    }
  }

  count(client: string): number {
    return this.list(client).length;
  }

  /** Saves `content` (null = the file did not exist) and prunes old backups. */
  save(client: string, content: string | null, ext: string): string {
    const dir = this.dir(client);
    mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[-:.]/g, '');
    const seq = String(this.list(client).length).padStart(4, '0');
    const file = path.join(dir, `${stamp}-${seq}.${content === null ? 'absent' : ext}`);
    writeFileSync(file, content ?? '', { encoding: 'utf8', mode: 0o600 });
    const all = this.list(client);
    for (const old of all.slice(0, Math.max(0, all.length - this.keep))) rmSync(old, { force: true });
    return file;
  }

  /** Latest backup: `{ content: null }` means the original file did not exist. */
  async latest(client: string): Promise<{ file: string; content: string | null } | null> {
    const file = this.list(client).at(-1);
    if (!file) return null;
    return { file, content: file.endsWith('.absent') ? null : await readFile(file, 'utf8') };
  }

  discard(file: string): void {
    rmSync(file, { force: true });
  }
}
