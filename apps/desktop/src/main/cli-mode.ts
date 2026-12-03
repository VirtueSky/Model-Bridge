// `ModelBridge.exe --cli <command>`: runs the headless CLI of apps/local-server
// under Electron's Node runtime (ADR 0005).
import { createReadStream, fstatSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Socket } from 'node:net';
import type { Readable, Writable } from 'node:stream';
import { BrowserWindow, app } from 'electron';
import { configureCliRuntime, runCli } from '@modelbridge/local-server';
import { configureElectronPaths, selfCliCommand } from './paths.js';

/** Electron's `process.stdin` never yields data in the main process on Windows; read fd 0 directly. */
export function openStdin(): Readable {
  try {
    const st = fstatSync(0);
    if (st.isFile()) return createReadStream('', { fd: 0, autoClose: false });
  } catch {
    /* fall through */
  }
  try {
    return new Socket({ fd: 0, readable: true, writable: false });
  } catch {
    return createReadStream('', { fd: 0, autoClose: false });
  }
}

/** Removes session dirs of earlier CLI runs that Chromium kept locked at exit (older than a day). */
function sweepOldSessions(): void {
  const dayAgo = Date.now() - 86_400_000;
  try {
    for (const name of readdirSync(tmpdir())) {
      if (!name.startsWith('modelbridge-cli-')) continue;
      const dir = path.join(tmpdir(), name);
      try {
        if (statSync(dir).mtimeMs < dayAgo) rmSync(dir, { recursive: true, force: true });
      } catch {
        /* in use or already gone */
      }
    }
  } catch {
    /* tmp not readable */
  }
}

function flush(stream: Writable): Promise<void> {
  return new Promise((resolve) => {
    if (stream.writableLength === 0) return resolve();
    stream.write('', () => resolve());
  });
}

export async function runCliMode(args: string[]): Promise<void> {
  if (process.platform === 'darwin') app.dock?.hide();
  configureElectronPaths();
  // CLI processes (server, bridge, …) run side by side: give each a private,
  // throwaway Chromium session dir, no GPU, and only fatal Chromium logs so
  // stderr (seen in MCP client logs) stays clean.
  sweepOldSessions();
  const session = mkdtempSync(path.join(tmpdir(), 'modelbridge-cli-'));
  app.setPath('sessionData', session);
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('log-level', '3');
  configureCliRuntime({ selfCommand: selfCliCommand, stdin: openStdin });
  let code = 1;
  try {
    code = await runCli([process.execPath, 'modelbridge', ...args]);
  } catch (err) {
    process.stderr.write(`Error: ${(err as Error).message}\n`);
  }
  // Test evidence that CLI mode never opens a window (unpackaged e2e runs only).
  if (process.env.MODELBRIDGE_E2E === '1' && !app.isPackaged)
    process.stderr.write(`[e2e] windows=${BrowserWindow.getAllWindows().length}
`);
  await Promise.all([flush(process.stdout), flush(process.stderr)]);
  try {
    rmSync(session, { recursive: true, force: true });
  } catch {
    /* Chromium may still hold a file; the OS temp cleaner removes it later */
  }
  app.exit(code);
}
