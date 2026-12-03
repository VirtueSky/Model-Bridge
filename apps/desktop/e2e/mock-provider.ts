// Minimal OpenAI-compatible HTTP mock for end-to-end tests (no network, no cost).
// The app reaches it through MODELBRIDGE_TEST_OPENAI_BASE_URL (loopback only).
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

export const GOOD_KEY = 'sk-proj-E2EGOODKEY0123456789abcdef';
export const BAD_KEY = 'sk-proj-E2EBADKEY00000000000000000';
const PNG_1X1 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

export interface MockProvider {
  baseUrl: string;
  /** Delay applied to generation endpoints (ms). */
  delayMs: number;
  calls: string[];
  close(): Promise<void>;
}

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const text = Buffer.concat(chunks).toString('utf8');
  return text ? (JSON.parse(text) as Record<string, unknown>) : {};
}

export async function startMockOpenAI(): Promise<MockProvider> {
  const state = { delayMs: 0, calls: [] as string[] };
  const models = ['gpt-mock-text', 'gpt-image-mock'];
  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    state.calls.push(`${req.method} ${url.pathname}`);
    if (req.headers.authorization !== `Bearer ${GOOD_KEY}`) {
      return json(res, 401, {
        error: {
          message: 'Incorrect API key provided.',
          type: 'invalid_request_error',
          code: 'invalid_api_key',
        },
      });
    }
    const created = 1_700_000_000;
    if (req.method === 'GET' && url.pathname === '/v1/models') {
      return json(res, 200, {
        object: 'list',
        data: models.map((id) => ({ id, object: 'model', created, owned_by: 'mock' })),
      });
    }
    const m = /^\/v1\/models\/(.+)$/.exec(url.pathname);
    if (req.method === 'GET' && m) {
      const id = decodeURIComponent(m[1]!);
      return models.includes(id)
        ? json(res, 200, { id, object: 'model', created, owned_by: 'mock' })
        : json(res, 404, { error: { message: 'not found', type: 'invalid_request_error' } });
    }
    if (req.method === 'POST' && url.pathname === '/v1/responses') {
      const b = await body(req);
      if (state.delayMs) await new Promise((r) => setTimeout(r, state.delayMs));
      const text = `mock reply to: ${String(b.input).slice(0, 50)}`;
      return json(res, 200, {
        id: 'resp_mock',
        object: 'response',
        created_at: created,
        status: 'completed',
        model: b.model,
        output: [
          {
            type: 'message',
            id: 'msg_mock',
            role: 'assistant',
            status: 'completed',
            content: [{ type: 'output_text', text, annotations: [] }],
          },
        ],
        output_text: text,
        usage: {
          input_tokens: 11,
          output_tokens: 7,
          total_tokens: 18,
          input_tokens_details: { cached_tokens: 0 },
          output_tokens_details: { reasoning_tokens: 0 },
        },
      });
    }
    if (req.method === 'POST' && url.pathname === '/v1/images/generations') {
      await body(req);
      if (state.delayMs) await new Promise((r) => setTimeout(r, state.delayMs));
      return json(res, 200, {
        created,
        data: [{ b64_json: PNG_1X1 }],
        output_format: 'png',
        usage: { input_tokens: 5, output_tokens: 100, total_tokens: 105 },
      });
    }
    json(res, 404, {
      error: { message: `no mock for ${req.method} ${url.pathname}`, type: 'invalid_request_error' },
    });
  });
  const port = await new Promise<number>((r) =>
    server.listen(0, '127.0.0.1', () => r((server.address() as { port: number }).port)),
  );
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    get delayMs() {
      return state.delayMs;
    },
    set delayMs(v: number) {
      state.delayMs = v;
    },
    calls: state.calls,
    close: () => new Promise((r) => server.close(() => r())),
  };
}
