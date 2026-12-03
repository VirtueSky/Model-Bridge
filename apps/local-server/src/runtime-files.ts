import { readFileSync, rmSync, writeFileSync } from 'node:fs';

/** Thrown when another live server owns the data directory. */
export class AlreadyRunningError extends Error {
  constructor(readonly pid: number) {
    super(`A ModelBridge server is already running for this data directory (pid ${pid}).`);
    this.name = 'AlreadyRunningError';
  }
}

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

interface LockInfo {
  pid: number;
  startedAt: string;
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

/**
 * Single-instance lock: `server.lock` is created exclusively. A lock left by a
 * dead process is considered stale and reclaimed. Returns a release function.
 */
export function acquireLock(file: string): () => void {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      writeFileSync(file, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() } satisfies LockInfo), {
        flag: 'wx',
        mode: 0o600,
      });
      return () => {
        const info = readJson<LockInfo>(file);
        if (info?.pid === process.pid) rmSync(file, { force: true });
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      const info = readJson<LockInfo>(file);
      if (info && isProcessAlive(info.pid)) throw new AlreadyRunningError(info.pid);
      rmSync(file, { force: true }); // stale lock
    }
  }
  throw new Error('Could not acquire the server lock.');
}

export function readLock(file: string): LockInfo | null {
  return readJson<LockInfo>(file);
}

/** Runtime info for the local control channel; contains a per-start admin secret. */
export interface ControlInfo {
  pid: number;
  host: string;
  port: number;
  secret: string;
  startedAt: string;
  version: string;
}

export function writeControl(file: string, info: ControlInfo): void {
  rmSync(file, { force: true });
  // 0600 on POSIX; on Windows the per-user %APPDATA% directory already restricts access.
  writeFileSync(file, JSON.stringify(info), { flag: 'wx', mode: 0o600 });
}

export function readControl(file: string): ControlInfo | null {
  return readJson<ControlInfo>(file);
}

export function removeControl(file: string, pid = process.pid): void {
  const info = readControl(file);
  if (!info || info.pid === pid) rmSync(file, { force: true });
}
