// `ModelBridge --cli …` runs the headless CLI inside Electron without a window
// (task 4.2). Uses the unpackaged app (`electron apps/desktop`), built by the
// vitest global setup.
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const APP_DIR = fileURLToPath(new URL('..', import.meta.url));
const ELECTRON = createRequire(join(APP_DIR, 'package.json'))('electron') as string;
let dir: string;

function cli(args: string[], input?: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = execFile(
      ELECTRON,
      [APP_DIR, '--cli', ...args],
      {
        env: {
          ...process.env,
          MODELBRIDGE_HOME: dir,
          MODELBRIDGE_E2E: '1',
          MODELBRIDGE_KEYRING_SERVICE: `ModelBridge-test-clim-${process.pid}`,
        },
        timeout: 60_000,
        windowsHide: true,
      },
      (err, stdout, stderr) =>
        resolve({ code: err ? ((err as { code?: number }).code ?? 1) : 0, stdout, stderr }),
    );
    if (input !== undefined) child.stdin?.end(input);
  });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mb-clim-'));
});
afterEach(async () => {
  await cli(['stop']);
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

describe('--cli mode', () => {
  it('`status` prints the state, opens no window and exits 0', async () => {
    const r = await cli(['status']);
    expect(r.stdout.trim()).toBe('stopped');
    expect(r.stderr).toContain('[e2e] windows=0');
    expect(r.code).toBe(0);
  });

  it('returns a non-zero exit code on errors', async () => {
    const r = await cli(['client', 'remove', 'nobody', '--yes']);
    expect(r.code).not.toBe(0);
    expect(r.stderr).toContain('Error');
    const unknown = await cli(['no-such-command']);
    expect(unknown.code).not.toBe(0);
  });

  it('`start` spawns a background server through the same binary; `status`/`stop` control it', async () => {
    const port = await new Promise<number>((r) => {
      const srv = createServer().listen(0, '127.0.0.1', () => {
        const p = (srv.address() as { port: number }).port;
        srv.close(() => r(p));
      });
    });
    expect((await cli(['config', 'set', 'port', String(port)])).code).toBe(0);
    const started = await cli(['start']);
    expect(started.code).toBe(0);
    expect(started.stdout).toContain('started in the background');
    const status = await cli(['status', '--json']);
    expect(JSON.parse(status.stdout.trim().split('\n').at(-1)!)).toMatchObject({ running: true });
    const stopped = await cli(['stop']);
    expect(stopped.code).toBe(0);
    expect((await cli(['status'])).stdout.trim()).toBe('stopped');
  }, 90_000);

  it('reads piped stdin (provider key via --stdin) despite Electron main-process stdin limits', async () => {
    const r = await cli(
      ['provider', 'set-key', 'openai', '--stdin', '--no-test'],
      'sk-proj-CLIMODEPIPEDKEY0123456789\n',
    );
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('sk-');
    expect(r.stdout).not.toContain('CLIMODEPIPEDKEY0123456789');
    await cli(['provider', 'remove', 'openai', '--yes']);
  });
});
