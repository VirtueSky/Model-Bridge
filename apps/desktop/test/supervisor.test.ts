// Integration tests for ServerSupervisor with real server processes
// (apps/local-server dist/bin.js, built by tests/global-setup.ts).
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isProcessAlive, type Logger } from '@modelbridge/local-server';
import { createRepos, dataPaths, openDatabase } from '@modelbridge/storage-local';
import { ServerSupervisor, type SupervisorOptions } from '../src/main/supervisor.js';

const BIN = fileURLToPath(new URL('../../local-server/dist/bin.js', import.meta.url));
const STUBBORN = fileURLToPath(new URL('./fixtures/stubborn-server.mjs', import.meta.url));
const run = promisify(execFile);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const logger: Logger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };
let dir: string;
let supervisors: ServerSupervisor[] = [];
let extraPids: number[] = [];

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });
}

async function setPort(port: number) {
  const db = openDatabase(dataPaths(dir).db);
  createRepos(db).settings.update({ port });
  db.close();
}

const spawnReal = (): ChildProcess =>
  spawn(process.execPath, [BIN, '--data-dir', dir, 'serve'], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, MODELBRIDGE_HOME: dir },
  });

function supervisor(opts: Partial<SupervisorOptions> = {}): ServerSupervisor {
  const s = new ServerSupervisor({
    dataDir: dir,
    logger,
    spawnServer: spawnReal,
    pollMs: 200,
    startTimeoutMs: 20_000,
    ...opts,
  });
  supervisors.push(s);
  return s;
}

async function waitFor(pred: () => boolean, ms = 20_000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (pred()) return;
    await sleep(50);
  }
  throw new Error('timed out waiting for condition');
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'mb-sup-'));
  await setPort(await freePort());
});

afterEach(async () => {
  for (const s of supervisors) {
    await s.stop().catch(() => undefined);
    s.dispose();
  }
  supervisors = [];
  for (const pid of extraPids) {
    try {
      process.kill(pid);
    } catch {
      /* gone */
    }
  }
  extraPids = [];
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

describe('ServerSupervisor', () => {
  it('starts its own server and reports running only after health', async () => {
    const s = supervisor();
    const states: string[] = [];
    s.on('status', (st) => states.push(st.state));
    const status = await s.start();
    expect(status.state).toBe('running');
    expect(status.owner).toBe('app');
    expect(states[0]).toBe('starting');
    const res = await fetch(`http://127.0.0.1:${status.port}/health`);
    expect(res.ok).toBe(true);
    expect(status.endpoint).toBe(`http://127.0.0.1:${status.port}/mcp`);
    const stopped = await s.stop();
    expect(stopped.state).toBe('stopped');
    expect(isProcessAlive(status.pid!)).toBe(false);
  });

  it('attaches to a server started with `modelbridge start` without spawning another', async () => {
    const started = await run(process.execPath, [BIN, '--data-dir', dir, 'start'], {
      env: { ...process.env, MODELBRIDGE_HOME: dir },
    });
    expect(started.stdout).toContain('started in the background');
    const spawnServer = vi.fn(spawnReal);
    const s = supervisor({ spawnServer });
    const status = await s.init();
    expect(status).toMatchObject({ state: 'running', owner: 'external' });
    extraPids.push(status.pid!);
    // Start is a no-op while attached.
    expect((await s.start()).owner).toBe('external');
    expect(spawnServer).not.toHaveBeenCalled();
    // Stopping an external server goes through the control channel.
    const stopped = await s.stop();
    expect(stopped.state).toBe('stopped');
    expect(isProcessAlive(status.pid!)).toBe(false);
  });

  it('stops restarting after 3 crashes within the window', async () => {
    const s = supervisor({ restartPolicy: { delaysMs: [100, 200, 300], maxRestarts: 3, windowMs: 60_000 } });
    let status = await s.start();
    expect(status.state).toBe('running');
    for (let crash = 1; crash <= 3; crash++) {
      const pid = status.pid!;
      // SIGKILL simulates a crash. Plain SIGTERM on POSIX makes the server shut down
      // gracefully with exit 0, which the supervisor rightly treats as a clean stop.
      process.kill(pid, 'SIGKILL');
      if (crash < 3) {
        await waitFor(() => s.status.state === 'running' && s.status.pid !== pid);
        status = s.status;
      }
    }
    await waitFor(() => s.status.state === 'error');
    expect(s.status.error?.code).toBe('CRASH_LOOP');
    expect(s.status.restarts).toBe(2);
    expect(s.hasChild).toBe(false);
  });

  it('does not restart an app-owned server stopped cleanly from the terminal', async () => {
    const s = supervisor({ restartPolicy: { delaysMs: [50], maxRestarts: 3, windowMs: 60_000 } });
    const st = await s.start();
    await run(process.execPath, [BIN, '--data-dir', dir, 'stop'], {
      env: { ...process.env, MODELBRIDGE_HOME: dir },
    });
    await waitFor(() => s.status.state === 'stopped', 10_000);
    await sleep(500);
    expect(s.status.state).toBe('stopped');
    expect(isProcessAlive(st.pid!)).toBe(false);
  });

  it('reports a port conflict as error without killing the other process', async () => {
    const blocker: Server = createServer();
    const port = await new Promise<number>((r) =>
      blocker.listen(0, '127.0.0.1', () => r((blocker.address() as { port: number }).port)),
    );
    await setPort(port);
    try {
      const s = supervisor();
      const status = await s.start();
      expect(status.state).toBe('error');
      expect(status.error?.code).toBe('PORT_IN_USE');
      expect(status.error?.message).toContain(String(port));
      expect(blocker.listening).toBe(true);
    } finally {
      blocker.close();
    }
  });

  it('kills only its own child when graceful stop misses the deadline', async () => {
    const s = supervisor({
      spawnServer: () =>
        spawn(process.execPath, [STUBBORN, dir], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }),
      stopDeadlineMs: 500,
    });
    const status = await s.start();
    expect(status).toMatchObject({ state: 'running', owner: 'app' });
    const pid = status.pid!;
    const stopped = await s.stop();
    expect(stopped.state).toBe('stopped');
    await waitFor(() => !isProcessAlive(pid), 5000);
  });

  it('detects an external server that goes away', async () => {
    await run(process.execPath, [BIN, '--data-dir', dir, 'start'], {
      env: { ...process.env, MODELBRIDGE_HOME: dir },
    });
    const s = supervisor();
    expect((await s.init()).owner).toBe('external');
    await run(process.execPath, [BIN, '--data-dir', dir, 'stop'], {
      env: { ...process.env, MODELBRIDGE_HOME: dir },
    });
    await waitFor(() => s.status.state === 'stopped', 5000);
  });
});
