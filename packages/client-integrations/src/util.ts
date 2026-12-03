// Shared helpers: secret masking, shell-free command execution, executable
// lookup without spawning `.cmd` files, atomic writes and config backups.
import {
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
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

export { findExecutable, runCommand, type Env, type RunResult, type Runner } from '@modelbridge/proc';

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
