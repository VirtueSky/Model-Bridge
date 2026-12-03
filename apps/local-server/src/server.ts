import { randomBytes } from 'node:crypto';
import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAppContext, type AppContext, type AppContextOptions } from './context.js';
import { createRequestListener } from './http.js';
import { createLogger, type Logger } from './logger.js';
import { createModelBridgeMcpHandler } from './mcp.js';
import { acquireLock, removeControl, writeControl } from './runtime-files.js';
import { VERSION } from './version.js';

export class PortInUseError extends Error {
  constructor(readonly port: number) {
    super(`Port ${port} is already in use by another process. Choose another port with \`modelbridge config set port <port>\`.`);
    this.name = 'PortInUseError';
  }
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost']);
const PRUNE_INTERVAL_MS = 6 * 60 * 60 * 1000;

export interface StartOptions extends AppContextOptions {
  logger?: Logger;
  /** Overrides the configured port (0 = random, for tests). */
  port?: number;
}

export interface RunningServer {
  app: AppContext;
  url: string;
  port: number;
  /** Graceful shutdown: stop accepting, drain/cancel, close everything. Idempotent. */
  close(reason?: string): Promise<void>;
  /** Resolves once the server has fully stopped. */
  closed: Promise<void>;
}

export async function startServer(opts: StartOptions = {}): Promise<RunningServer> {
  const app = createAppContext(opts);
  const logger = opts.logger ?? createLogger({ dir: app.paths.logs });
  let releaseLock: (() => void) | null = null;
  try {
    releaseLock = acquireLock(app.paths.lock);
  } catch (err) {
    app.close();
    throw err;
  }

  const settings = app.repos.settings.get();
  if (!LOOPBACK.has(settings.host)) {
    releaseLock();
    app.close();
    throw new ConfigError(`Refusing to bind to "${settings.host}": ModelBridge only listens on 127.0.0.1.`);
  }

  const startedAt = new Date();
  const controlSecret = `mbc_${randomBytes(32).toString('base64url')}`;
  let accepting = true;
  let http: HttpServer | null = null;
  let boundPort = 0;
  let closing: Promise<void> | null = null;
  let resolveClosed!: () => void;
  const closed = new Promise<void>((r) => (resolveClosed = r));

  const mcp = createModelBridgeMcpHandler(app, logger);
  const close = (reason = 'shutdown'): Promise<void> => {
    closing ??= (async () => {
      logger.info('server stopping', { reason });
      accepting = false;
      clearInterval(pruneTimer);
      http?.close();
      await app.requests.shutdown(app.repos.settings.get().shutdownDrainMs);
      await mcp.close().catch(() => undefined);
      http?.closeAllConnections();
      await new Promise<void>((r) => (http ? http.close(() => r()) : r()));
      removeControl(app.paths.control);
      app.close();
      releaseLock?.();
      logger.info('server stopped');
      resolveClosed();
    })();
    return closing;
  };

  http = createServer(
    createRequestListener({
      app,
      logger,
      mcp,
      port: () => boundPort,
      controlSecret,
      extraOrigins: (process.env.MODELBRIDGE_ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
      onShutdownRequested: () => void close('control channel'),
      isAccepting: () => accepting,
      startedAt,
    }),
  );
  http.requestTimeout = 0; // long image generations; our request manager enforces timeouts
  http.headersTimeout = 30_000;

  const port = opts.port ?? settings.port;
  try {
    await new Promise<void>((resolve, reject) => {
      http!.once('error', reject);
      http!.listen(port, '127.0.0.1', () => {
        http!.off('error', reject);
        resolve();
      });
    });
  } catch (err) {
    releaseLock();
    app.close();
    if ((err as NodeJS.ErrnoException).code === 'EADDRINUSE') throw new PortInUseError(port);
    throw err;
  }
  boundPort = (http.address() as AddressInfo).port;

  writeControl(app.paths.control, {
    pid: process.pid,
    host: '127.0.0.1',
    port: boundPort,
    secret: controlSecret,
    startedAt: startedAt.toISOString(),
    version: VERSION,
  });

  const prune = () => {
    try {
      const n = app.requests.pruneHistory();
      if (n) logger.info('history pruned', { removed: n });
    } catch (err) {
      logger.warn('history prune failed', { err });
    }
  };
  prune();
  // Refresh CLI provider status in the background (never calls a model).
  void app.refreshCliStatus().catch((err: unknown) => logger.warn('cli status refresh failed', { err }));
  const pruneTimer = setInterval(prune, PRUNE_INTERVAL_MS);
  pruneTimer.unref();

  const url = `http://127.0.0.1:${boundPort}/mcp`;
  logger.info('server started', { url, pid: process.pid, version: VERSION });
  return { app, url, port: boundPort, close, closed };
}
