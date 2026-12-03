import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { redactor } from '@modelbridge/core';

export interface BridgeOptions {
  url: string;
  token: string | undefined;
  input: Readable;
  output: Writable;
  /** Diagnostics only; MCP traffic never goes here. */
  errorOutput: Writable;
  fetch?: typeof globalThis.fetch;
}

type JsonRpcId = string | number;
interface JsonRpcMessage {
  jsonrpc?: string;
  id?: JsonRpcId | null;
  method?: string;
  params?: { requestId?: JsonRpcId; protocolVersion?: string } & Record<string, unknown>;
  result?: { protocolVersion?: string } & Record<string, unknown>;
}

const isRequest = (m: JsonRpcMessage) => typeof m.method === 'string' && m.id !== undefined && m.id !== null;

/**
 * stdio ⇄ Streamable HTTP proxy (ADR 0001 §6). Reads newline-delimited
 * JSON-RPC from `input`, POSTs each message to the local ModelBridge server
 * with the bearer token, and writes every JSON-RPC message from the response
 * (JSON or SSE) to `output`. Only MCP messages are written to `output`.
 */
export function runBridge(opts: BridgeOptions): Promise<void> {
  const fetchFn = opts.fetch ?? globalThis.fetch;
  const log = (msg: string) => opts.errorOutput.write(`[modelbridge bridge] ${redactor.redact(msg)}\n`);
  const write = (msg: unknown) => opts.output.write(`${JSON.stringify(msg)}\n`);
  const inflight = new Map<string, AbortController>();
  const pending = new Set<Promise<void>>();
  let protocolVersion: string | null = null;
  let warnedDown = false;

  const replyError = (id: JsonRpcId | null | undefined, code: number, message: string) => {
    if (id !== undefined && id !== null) write({ jsonrpc: '2.0', id, error: { code, message } });
  };

  if (!opts.token) log('MODELBRIDGE_TOKEN is not set; every request will be rejected. Add the client token to the MCP config env.');

  const emitBody = async (res: Response) => {
    const type = res.headers.get('content-type') ?? '';
    if (type.includes('text/event-stream') && res.body) {
      const decoder = new TextDecoder();
      let buffer = '';
      let data: string[] = [];
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        buffer += decoder.decode(chunk, { stream: true });
        let nl: number;
        while ((nl = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, nl).replace(/\r$/, '');
          buffer = buffer.slice(nl + 1);
          if (line === '') {
            if (data.length) emitJson(data.join('\n'));
            data = [];
          } else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
        }
      }
      if (data.length) emitJson(data.join('\n'));
      return;
    }
    const text = await res.text();
    if (text.trim()) emitJson(text);
  };

  const emitJson = (text: string) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      log('ignored a non-JSON response chunk from the server');
      return;
    }
    for (const m of (Array.isArray(parsed) ? parsed : [parsed]) as JsonRpcMessage[]) {
      if (m?.result && typeof m.result.protocolVersion === 'string') protocolVersion = m.result.protocolVersion;
      write(m);
    }
  };

  const forward = async (raw: string, msg: JsonRpcMessage) => {
    const key = isRequest(msg) ? String(msg.id) : null;
    const controller = new AbortController();
    if (key) inflight.set(key, controller);
    if (msg.method === 'notifications/cancelled' && msg.params?.requestId !== undefined) {
      inflight.get(String(msg.params.requestId))?.abort();
    }
    try {
      const headers: Record<string, string> = {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      };
      if (opts.token) headers.authorization = `Bearer ${opts.token}`;
      if (protocolVersion) headers['mcp-protocol-version'] = protocolVersion;
      const res = await fetchFn(opts.url, { method: 'POST', headers, body: raw, signal: controller.signal });
      warnedDown = false;
      if (res.status === 401) {
        log('the server rejected the access token (401). Check MODELBRIDGE_TOKEN or rotate the client token.');
        await res.body?.cancel();
        return replyError(msg.id, -32001, 'ModelBridge rejected the access token (AUTH_REQUIRED).');
      }
      if (!res.ok && res.status !== 202) {
        const ct = res.headers.get('content-type') ?? '';
        if (ct.includes('json') || ct.includes('event-stream')) return await emitBody(res);
        await res.body?.cancel();
        return replyError(msg.id, -32000, `ModelBridge returned HTTP ${res.status}.`);
      }
      await emitBody(res);
    } catch (err) {
      if (controller.signal.aborted) return; // cancelled by the client; no response expected
      if (!warnedDown) {
        log(`cannot reach the ModelBridge server at ${opts.url}. Start it with \`modelbridge start\`.`);
        warnedDown = true;
      }
      replyError(msg.id, -32000, `ModelBridge server is not reachable at ${opts.url}: ${(err as Error).message}`);
    } finally {
      if (key) inflight.delete(key);
    }
  };

  return new Promise<void>((resolve) => {
    const rl = createInterface({ input: opts.input, crlfDelay: Infinity });
    rl.on('line', (line) => {
      const raw = line.trim();
      if (!raw) return;
      let msg: JsonRpcMessage;
      try {
        msg = JSON.parse(raw) as JsonRpcMessage;
      } catch {
        write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
        return;
      }
      const p = forward(raw, msg).catch((err: unknown) => {
        log(`unexpected bridge error: ${(err as Error).message}`);
      });
      pending.add(p);
      void p.finally(() => pending.delete(p));
    });
    rl.on('close', () => {
      void Promise.allSettled([...pending]).then(() => resolve());
    });
  });
}
