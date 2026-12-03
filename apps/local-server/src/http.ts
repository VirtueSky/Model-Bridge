import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { toNodeHandler } from '@modelcontextprotocol/node';
import type { McpHttpHandler } from '@modelcontextprotocol/server';
import type { AppContext } from './context.js';
import type { Logger } from './logger.js';
import { VERSION } from './version.js';

export interface HttpOptions {
  app: AppContext;
  logger: Logger;
  mcp: McpHttpHandler;
  /** Port the server listens on (for Host validation). */
  port: () => number;
  /** Per-start admin secret for /_control. */
  controlSecret: string;
  /** Extra allowed browser origins (e.g. MCP Inspector), from MODELBRIDGE_ALLOWED_ORIGINS. */
  extraOrigins?: string[];
  onShutdownRequested: () => void;
  isAccepting: () => boolean;
  startedAt: Date;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  if (res.headersSent) return;
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(text);
}

function sendError(res: ServerResponse, err: HttpError, headers: Record<string, string> = {}): void {
  sendJson(res, err.status, { error: { code: err.code, message: err.message } }, headers);
}

const LOOPBACK_HOSTNAMES = ['127.0.0.1', 'localhost', '[::1]'];

function checkHost(req: IncomingMessage, port: number): void {
  const host = (req.headers.host ?? '').toLowerCase();
  if (!LOOPBACK_HOSTNAMES.some((h) => host === `${h}:${port}`)) {
    throw new HttpError(403, 'FORBIDDEN_HOST', 'Host header is not allowed.');
  }
}

function checkOrigin(req: IncomingMessage, port: number, extra: string[]): void {
  const origin = req.headers.origin;
  if (origin === undefined) return; // non-browser clients (CLI agents) send no Origin
  const allowed = new Set([...LOOPBACK_HOSTNAMES.map((h) => `http://${h}:${port}`), ...extra]);
  if (!allowed.has(origin.toLowerCase())) throw new HttpError(403, 'FORBIDDEN_ORIGIN', 'Origin is not allowed.');
}

function bearer(req: IncomingMessage): string | null {
  const m = /^Bearer\s+(\S+)\s*$/i.exec(req.headers.authorization ?? '');
  return m ? m[1]! : null;
}

function secretsEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const declared = Number(req.headers['content-length'] ?? 0);
  if (declared > limit) throw new HttpError(413, 'PAYLOAD_TOO_LARGE', `Request body exceeds ${limit} bytes.`);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new HttpError(413, 'PAYLOAD_TOO_LARGE', `Request body exceeds ${limit} bytes.`);
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

interface JsonRpcLike {
  method?: unknown;
  params?: { requestId?: unknown };
}

/** Maps legacy (2025) `notifications/cancelled` POSTs to the running request (ADR 0001 §5). */
function forwardLegacyCancellations(app: AppContext, clientId: string, body: unknown): void {
  const messages = Array.isArray(body) ? body : [body];
  for (const m of messages as JsonRpcLike[]) {
    if (m && m.method === 'notifications/cancelled') {
      const id = m.params?.requestId;
      if (typeof id === 'string' || typeof id === 'number') app.requests.cancelByExternalId(clientId, id);
    }
  }
}

export function createRequestListener(opts: HttpOptions) {
  const node = toNodeHandler(opts.mcp, {
    maxRequestBodySize: Math.max(1, opts.app.repos.settings.get().maxBodyBytes),
    onerror: (error) => opts.logger.error('mcp adapter error', { err: error }),
  });
  const extraOrigins = (opts.extraOrigins ?? []).map((o) => o.toLowerCase());

  const handleControl = async (req: IncomingMessage, res: ServerResponse, path: string) => {
    const token = bearer(req);
    if (!token || !secretsEqual(token, opts.controlSecret)) {
      throw new HttpError(401, 'AUTH_REQUIRED', 'A valid control secret is required.');
    }
    if (path === '/_control/status' && req.method === 'GET') {
      const now = Date.now();
      return sendJson(res, 200, {
        status: opts.isAccepting() ? 'running' : 'stopping',
        pid: process.pid,
        version: VERSION,
        port: opts.port(),
        startedAt: opts.startedAt.toISOString(),
        uptimeMs: now - opts.startedAt.getTime(),
        activeRequests: opts.app.requests.activeCount,
        queuedRequests: opts.app.requests.limiter.queued,
      });
    }
    if (path === '/_control/shutdown' && req.method === 'POST') {
      sendJson(res, 202, { status: 'stopping' });
      opts.onShutdownRequested();
      return;
    }
    throw new HttpError(404, 'NOT_FOUND', 'Not found.');
  };

  const handleMcp = async (req: IncomingMessage, res: ServerResponse) => {
    if (!opts.isAccepting()) throw new HttpError(503, 'SHUTTING_DOWN', 'ModelBridge is shutting down.');
    let parsed: unknown;
    if (req.method === 'POST') {
      const raw = await readBody(req, opts.app.repos.settings.get().maxBodyBytes);
      try {
        parsed = JSON.parse(raw.toString('utf8'));
      } catch {
        return sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      }
    }
    const client = opts.app.clients.authenticate(bearer(req));
    if (!client) {
      throw new HttpError(401, 'AUTH_REQUIRED', 'A valid ModelBridge access token is required.');
    }
    if (parsed !== undefined) forwardLegacyCancellations(opts.app, client.id, parsed);
    (req as IncomingMessage & { auth?: unknown }).auth = { token: '[redacted]', clientId: client.id, scopes: [] };
    await node(req, res, parsed);
  };

  return (req: IncomingMessage, res: ServerResponse): void => {
    void (async () => {
      const port = opts.port();
      try {
        checkHost(req, port);
        checkOrigin(req, port, extraOrigins);
        const path = new URL(req.url ?? '/', 'http://localhost').pathname;
        if (path === '/health' && req.method === 'GET') {
          return sendJson(res, 200, { status: opts.isAccepting() ? 'ok' : 'stopping', version: VERSION });
        }
        if (path.startsWith('/_control/')) return await handleControl(req, res, path);
        if (path === '/mcp') return await handleMcp(req, res);
        throw new HttpError(404, 'NOT_FOUND', 'Not found.');
      } catch (err) {
        if (err instanceof HttpError) {
          if (err.status === 401 || err.status === 403) {
            opts.logger.warn('request rejected', { status: err.status, code: err.code, path: req.url });
          }
          return sendError(res, err, err.status === 401 ? { 'www-authenticate': 'Bearer' } : {});
        }
        opts.logger.error('unhandled http error', { err });
        sendError(res, new HttpError(500, 'INTERNAL_ERROR', 'Internal error.'));
      }
    })();
  };
}
