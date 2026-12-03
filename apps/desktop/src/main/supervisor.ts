// ServerSupervisor (design D3): attaches to or spawns the local MCP server and
// tracks its real state. Electron-free so it can be integration-tested with
// real processes (test/supervisor.test.ts).
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import {
  EXIT_ALREADY_RUNNING,
  EXIT_PORT_IN_USE,
  isProcessAlive,
  readControl,
  type ControlInfo,
  type Logger,
} from '@modelbridge/local-server';
import { dataPaths } from '@modelbridge/storage-local';
import type { ServerStatusView } from '../shared/ipc.js';

export type ServerState = ServerStatusView['state'];
export type Owner = 'app' | 'external';

export interface RestartPolicy {
  /** Delay before restart attempt n (last value repeats). */
  delaysMs: number[];
  /** Crashes tolerated inside `windowMs`; reaching it stops automatic restarts. */
  maxRestarts: number;
  windowMs: number;
}

export const DEFAULT_RESTART_POLICY: RestartPolicy = {
  delaysMs: [1000, 2000, 4000],
  maxRestarts: 3,
  windowMs: 60_000,
};

export interface SupervisorOptions {
  dataDir: string;
  /** Spawns `<self> --cli --data-dir <dir> serve` without a shell or window. */
  spawnServer(): ChildProcess;
  logger: Logger;
  restartPolicy?: RestartPolicy;
  /** How long to wait for a spawned server to become healthy. */
  startTimeoutMs?: number;
  /** Graceful-stop deadline before the app kills its own child. */
  stopDeadlineMs?: number;
  /** Poll interval for status/uptime and external-server liveness. */
  pollMs?: number;
  fetch?: typeof globalThis.fetch;
}

interface ControlStatus {
  status: 'running' | 'stopping';
  pid: number;
  version: string;
  port: number;
  startedAt: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class ServerSupervisor extends EventEmitter<{ status: [ServerStatusView] }> {
  private state: ServerState = 'stopped';
  private owner: Owner | null = null;
  private control: ControlInfo | null = null;
  private remote: ControlStatus | null = null;
  private error: { code: string; message: string } | null = null;
  private child: ChildProcess | null = null;
  private stderrTail: string[] = [];
  private crashTimes: number[] = [];
  private restartTimer: NodeJS.Timeout | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private restarts = 0;
  private op: Promise<unknown> = Promise.resolve();
  private readonly policy: RestartPolicy;
  private readonly fetchFn: typeof globalThis.fetch;
  private readonly paths;

  constructor(private readonly opts: SupervisorOptions) {
    super();
    this.policy = opts.restartPolicy ?? DEFAULT_RESTART_POLICY;
    this.fetchFn = opts.fetch ?? globalThis.fetch;
    this.paths = dataPaths(opts.dataDir);
  }

  get status(): ServerStatusView {
    const port = this.remote?.port ?? this.control?.port ?? null;
    return {
      state: this.state,
      owner: this.owner,
      port,
      endpoint:
        port && (this.state === 'running' || this.state === 'stopping')
          ? `http://127.0.0.1:${port}/mcp`
          : null,
      pid: this.remote?.pid ?? this.control?.pid ?? null,
      startedAt: this.remote?.startedAt ?? this.control?.startedAt ?? null,
      version: this.remote?.version ?? this.control?.version ?? null,
      error: this.error,
      logPath: this.paths.logs,
      restarts: this.restarts,
    };
  }

  /** Serializes start/stop/restart so concurrent clicks cannot race. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.op.then(fn, fn);
    this.op = next.catch(() => undefined);
    return next;
  }

  private set(
    state: ServerState,
    patch: { owner?: Owner | null; error?: { code: string; message: string } | null } = {},
  ): void {
    this.state = state;
    if ('owner' in patch) this.owner = patch.owner ?? null;
    if ('error' in patch) this.error = patch.error ?? null;
    this.emit('status', this.status);
  }

  /** Probes control.json + /_control/status (and /health). Null when no live server. */
  private async probe(): Promise<{ control: ControlInfo; status: ControlStatus } | null> {
    const control = readControl(this.paths.control);
    if (!control) return null;
    try {
      const res = await this.fetchFn(`http://127.0.0.1:${control.port}/_control/status`, {
        headers: { authorization: `Bearer ${control.secret}` },
        signal: AbortSignal.timeout(2000),
      });
      if (!res.ok) return null;
      const status = (await res.json()) as ControlStatus;
      const health = await this.fetchFn(`http://127.0.0.1:${control.port}/health`, {
        signal: AbortSignal.timeout(2000),
      });
      if (!health.ok) return null;
      return { control, status };
    } catch {
      return null;
    }
  }

  /** On app start: attach to a server started from the terminal, if any. */
  init(): Promise<ServerStatusView> {
    return this.serial(async () => {
      const live = await this.probe();
      if (live) {
        this.control = live.control;
        this.remote = live.status;
        this.set('running', { owner: 'external', error: null });
        this.opts.logger.info('attached to external server', {
          pid: live.control.pid,
          port: live.control.port,
        });
      }
      this.startPolling();
      return this.status;
    });
  }

  start(): Promise<ServerStatusView> {
    return this.serial(() => this.doStart(false));
  }

  private async doStart(isRestart: boolean): Promise<ServerStatusView> {
    if (this.state === 'running' || this.state === 'starting') return this.status;
    if (!isRestart) this.crashTimes = [];
    // Someone may have started a server meanwhile (e.g. `modelbridge start`).
    const live = await this.probe();
    if (live) {
      this.control = live.control;
      this.remote = live.status;
      this.set('running', { owner: 'external', error: null });
      return this.status;
    }
    this.set('starting', { owner: 'app', error: null });
    this.control = null;
    this.remote = null;
    this.stderrTail = [];
    let child: ChildProcess;
    try {
      child = this.opts.spawnServer();
    } catch (err) {
      this.set('error', { owner: null, error: { code: 'SPAWN_FAILED', message: (err as Error).message } });
      return this.status;
    }
    this.child = child;
    const collect = (chunk: Buffer) => {
      for (const line of chunk.toString('utf8').split(/\r?\n/)) {
        if (line.trim()) this.stderrTail.push(line);
      }
      if (this.stderrTail.length > 40) this.stderrTail.splice(0, this.stderrTail.length - 40);
    };
    child.stdout?.on('data', collect);
    child.stderr?.on('data', collect);
    let exitCode: number | null | undefined;
    const exited = new Promise<void>((resolve) =>
      child.once('exit', (code) => {
        exitCode = code;
        resolve();
      }),
    );
    child.once('exit', (code, signal) => this.onChildExit(child, code, signal));

    const deadline = Date.now() + (this.opts.startTimeoutMs ?? 20_000);
    while (Date.now() < deadline && exitCode === undefined) {
      const live = await this.probe();
      if (live && live.control.pid === child.pid) {
        this.control = live.control;
        this.remote = live.status;
        this.set('running', { owner: 'app', error: null });
        this.opts.logger.info('server running', { pid: child.pid, port: live.control.port });
        return this.status;
      }
      await Promise.race([sleep(200), exited]);
    }
    if (exitCode === undefined) {
      // Never became healthy: stop only the child we spawned.
      this.child = null;
      child.kill();
      await Promise.race([exited, sleep(3000)]);
      this.set('error', {
        owner: null,
        error: { code: 'START_TIMEOUT', message: 'The server did not become healthy in time.' },
      });
      return this.status;
    }
    this.child = null;
    const error = this.explainExit(exitCode);
    if (error.code === 'ALREADY_RUNNING') {
      const other = await this.probe();
      if (other) {
        this.control = other.control;
        this.remote = other.status;
        this.set('running', { owner: 'external', error: null });
        return this.status;
      }
    }
    this.set('error', { owner: null, error });
    return this.status;
  }

  private explainExit(code: number | null): { code: string; message: string } {
    const lastError =
      [...this.stderrTail].reverse().find((l) => l.startsWith('Error')) ?? this.stderrTail.at(-1) ?? '';
    const message = lastError.replace(/^Error(\s*\([A-Z_]+\))?:\s*/, '');
    if (code === EXIT_PORT_IN_USE) return { code: 'PORT_IN_USE', message };
    if (code === EXIT_ALREADY_RUNNING) return { code: 'ALREADY_RUNNING', message };
    return { code: 'SERVER_EXITED', message: message || `The server exited with code ${String(code)}.` };
  }

  private onChildExit(child: ChildProcess, code: number | null, signal: NodeJS.Signals | null): void {
    if (this.child !== child) return; // start failure or intentional stop: handled elsewhere
    this.child = null;
    if (this.state === 'stopping') return;
    if (code === 0) {
      // Clean exit (e.g. `modelbridge stop` from a terminal): respect it, no restart.
      this.opts.logger.info('server stopped outside the app');
      this.control = null;
      this.remote = null;
      this.set('stopped', { owner: null, error: null });
      return;
    }
    this.opts.logger.warn('server exited unexpectedly', { code, signal, tail: this.stderrTail.slice(-5) });
    this.control = null;
    this.remote = null;
    const now = Date.now();
    this.crashTimes = this.crashTimes.filter((t) => now - t < this.policy.windowMs);
    this.crashTimes.push(now);
    // Spec: N crashes within the window with limit N ⇒ stop restarting.
    if (this.crashTimes.length >= this.policy.maxRestarts) {
      this.set('error', {
        owner: null,
        error: {
          code: 'CRASH_LOOP',
          message: `The server crashed ${this.crashTimes.length} times in a row; automatic restart stopped.`,
        },
      });
      return;
    }
    const delay =
      this.policy.delaysMs[Math.min(this.crashTimes.length - 1, this.policy.delaysMs.length - 1)] ?? 1000;
    this.set('starting', {
      owner: 'app',
      error: { code: 'SERVER_CRASHED', message: `Restarting in ${Math.round(delay / 1000)}s…` },
    });
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      this.restarts++;
      void this.serial(async () => {
        if (this.state !== 'starting') return this.status;
        this.state = 'stopped';
        return this.doStart(true);
      });
    }, delay);
  }

  /** Gracefully stops the server. External servers are stopped only when asked. */
  stop(): Promise<ServerStatusView> {
    return this.serial(() => this.doStop());
  }

  private async doStop(): Promise<ServerStatusView> {
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    if (this.state === 'stopped' || this.state === 'error') {
      this.set(this.state === 'error' ? 'stopped' : this.state, { owner: null, error: null });
      return this.status;
    }
    const owner = this.owner;
    const child = this.child;
    const control = this.control ?? readControl(this.paths.control);
    this.set('stopping');
    const deadline = this.opts.stopDeadlineMs ?? 15_000;
    if (control) {
      await this.fetchFn(`http://127.0.0.1:${control.port}/_control/shutdown`, {
        method: 'POST',
        headers: { authorization: `Bearer ${control.secret}` },
        signal: AbortSignal.timeout(3000),
      }).catch(() => undefined);
    }
    if (owner === 'app' && child) {
      const exited = new Promise<boolean>((r) => {
        if (child.exitCode !== null || child.signalCode !== null) return r(true);
        child.once('exit', () => r(true));
      });
      const ok = await Promise.race([exited, sleep(deadline).then(() => false)]);
      if (!ok) {
        this.opts.logger.error('server did not stop before the deadline; killing the app-owned child', {
          pid: child.pid,
        });
        child.kill();
        await Promise.race([exited, sleep(3000)]);
      }
    } else if (control) {
      // External server: wait for it to exit, never kill it.
      const until = Date.now() + deadline;
      while (Date.now() < until && isProcessAlive(control.pid)) await sleep(150);
      if (isProcessAlive(control.pid)) {
        this.set('running', {
          error: { code: 'STOP_TIMEOUT', message: 'The external server is still shutting down.' },
        });
        return this.status;
      }
    }
    this.child = null;
    this.control = null;
    this.remote = null;
    this.set('stopped', { owner: null, error: null });
    return this.status;
  }

  restart(): Promise<ServerStatusView> {
    return this.serial(async () => {
      await this.doStop();
      if (this.state !== 'stopped') return this.status;
      return this.doStart(false);
    });
  }

  private startPolling(): void {
    if (this.pollTimer) return;
    this.pollTimer = setInterval(() => void this.poll(), this.opts.pollMs ?? 5000);
    this.pollTimer.unref();
  }

  /** Refreshes live data; detects an external server appearing or disappearing. */
  private async poll(): Promise<void> {
    if (this.state === 'starting' || this.state === 'stopping') return;
    const live = await this.probe();
    if (this.state === 'running') {
      if (live) {
        this.remote = live.status;
        this.control = live.control;
      } else if (this.owner === 'external') {
        this.control = null;
        this.remote = null;
        this.set('stopped', { owner: null, error: null });
      }
      return;
    }
    if (live && this.state === 'stopped') {
      this.control = live.control;
      this.remote = live.status;
      this.set('running', { owner: 'external', error: null });
    }
  }

  /** True when an app-owned child process is alive. */
  get hasChild(): boolean {
    return this.child !== null;
  }

  dispose(): void {
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.pollTimer = null;
    this.restartTimer = null;
  }
}
