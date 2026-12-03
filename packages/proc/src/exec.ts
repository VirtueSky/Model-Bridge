// Shell-free command execution and executable lookup (design D2). Shared by
// client-integrations (detecting agents) and the CLI providers (running them).
import { execFile } from 'node:child_process';
import { accessSync, constants, existsSync, statSync } from 'node:fs';
import path from 'node:path';

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface Runner {
  (
    executable: string,
    args: string[],
    opts?: { timeoutMs?: number; env?: NodeJS.ProcessEnv; cwd?: string },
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
        ...(opts.cwd ? { cwd: opts.cwd } : {}),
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

export function isExecutableFile(p: string, platform: NodeJS.Platform = process.platform): boolean {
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

/** Native codex.exe inside an npm global install (the `.cmd` shim cannot be spawned without a shell). */
export function codexFromNpmShim(arch: string) {
  const triple = arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc';
  const pkg = `codex-win32-${arch === 'arm64' ? 'arm64' : 'x64'}`;
  return (shimDir: string): string | null => {
    const candidates = [
      path.win32.join(shimDir, 'node_modules', '@openai', 'codex', 'node_modules', '@openai', pkg, 'vendor', triple, 'bin', 'codex.exe'),
      path.win32.join(shimDir, 'node_modules', '@openai', pkg, 'vendor', triple, 'bin', 'codex.exe'),
      path.win32.join(shimDir, 'node_modules', '@openai', 'codex', 'vendor', triple, 'codex', 'codex.exe'),
    ];
    return candidates.find((c) => existsSync(c)) ?? null;
  };
}
