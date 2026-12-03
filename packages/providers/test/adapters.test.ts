import { describe, expect, it } from 'vitest';
import { ModelBridgeError, ProviderError, normalizeError } from '@modelbridge/core';
import { createAnthropicAdapter } from '../src/anthropic.js';
import { createOpenAIAdapter } from '../src/openai.js';
import type { FetchLike } from '../src/shared.js';

type Handler = (url: URL, init: RequestInit, body: unknown) => Response | Promise<Response>;

interface Call {
  url: URL;
  method: string;
  headers: Headers;
  body: unknown;
}

/** HTTP mock: no network. Records calls and routes by method + pathname. */
function mockFetch(routes: Record<string, Handler>): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  const fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    const method = (init.method ?? 'GET').toUpperCase();
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ url, method, headers: new Headers(init.headers), body });
    init.signal?.throwIfAborted();
    const abortable = (p: Promise<Response>) =>
      new Promise<Response>((resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
        p.then(resolve, reject);
      });
    const handler = routes[`${method} ${url.pathname}`];
    if (!handler) return json(404, { error: { message: 'not found', type: 'not_found_error' } });
    return abortable(Promise.resolve(handler(url, init, body)));
  }) as FetchLike;
  return { fetch, calls };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const KEY = 'sk-test-0123456789abcdef';
const getApiKey = async () => KEY;
const signal = () => new AbortController().signal;
const PNG_B64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 1]).toString('base64');

describe('OpenAI adapter', () => {
  it('generates text via the Responses API and maps usage', async () => {
    const { fetch, calls } = mockFetch({
      'POST /v1/responses': () =>
        json(200, {
          id: 'resp_1',
          object: 'response',
          status: 'completed',
          output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Hello!', annotations: [] }] }],
          usage: { input_tokens: 12, output_tokens: 3, total_tokens: 15, input_tokens_details: { cached_tokens: 4 } },
        }),
    });
    const a = createOpenAIAdapter({ getApiKey, fetch });
    const r = await a.text!.generateText({ model: 'gpt-x', prompt: 'hi', system: 'be brief', maxOutputTokens: 50 }, signal());
    expect(r).toEqual({
      text: 'Hello!',
      finishReason: 'completed',
      usage: { inputTokens: 12, outputTokens: 3, cachedInputTokens: 4, imageCount: null, source: 'provider' },
    });
    expect(calls[0]!.body).toMatchObject({ model: 'gpt-x', input: 'hi', instructions: 'be brief', max_output_tokens: 50 });
    expect(calls[0]!.headers.get('authorization')).toBe(`Bearer ${KEY}`);
  });

  it('reports unknown usage when the response has none', async () => {
    const { fetch } = mockFetch({
      'POST /v1/responses': () =>
        json(200, { id: 'r', object: 'response', status: 'completed', output: [], output_text: '' }),
    });
    const r = await createOpenAIAdapter({ getApiKey, fetch }).text!.generateText({ model: 'm', prompt: 'p' }, signal());
    expect(r.usage).toEqual({ inputTokens: null, outputTokens: null, cachedInputTokens: null, imageCount: null, source: 'unknown' });
  });

  it('generates an image, decoding base64 and counting images', async () => {
    const { fetch, calls } = mockFetch({
      'POST /v1/images/generations': () =>
        json(200, { created: 1, data: [{ b64_json: PNG_B64 }], output_format: 'png', usage: { input_tokens: 20, output_tokens: 1000, total_tokens: 1020, input_tokens_details: { text_tokens: 20, image_tokens: 0 } } }),
    });
    const r = await createOpenAIAdapter({ getApiKey, fetch }).image!.generateImage(
      { model: 'gpt-image-x', prompt: 'neon', size: '1024x1536', quality: 'high', outputFormat: 'png' },
      signal(),
    );
    expect(r.images).toHaveLength(1);
    expect(r.images[0]!.mimeType).toBe('image/png');
    expect(r.images[0]!.data[0]).toBe(0x89);
    expect(r.usage).toMatchObject({ inputTokens: 20, outputTokens: 1000, imageCount: 1, source: 'provider' });
    expect(calls[0]!.body).toMatchObject({ size: '1024x1536', quality: 'high', output_format: 'png', n: 1 });
  });

  it('image without token usage still counts the image', async () => {
    const { fetch } = mockFetch({ 'POST /v1/images/generations': () => json(200, { created: 1, data: [{ b64_json: PNG_B64 }] }) });
    const r = await createOpenAIAdapter({ getApiKey, fetch }).image!.generateImage({ model: 'm', prompt: 'p' }, signal());
    expect(r.usage).toEqual({ inputTokens: null, outputTokens: null, cachedInputTokens: null, imageCount: 1, source: 'unknown' });
  });

  it('maps HTTP errors to ProviderError and normalized codes without leaking the key', async () => {
    const cases: [number, unknown, string][] = [
      [401, { error: { message: `Incorrect API key provided: ${KEY}`, type: 'invalid_request_error', code: 'invalid_api_key' } }, 'PROVIDER_AUTH_FAILED'],
      [429, { error: { message: 'quota', type: 'insufficient_quota', code: 'insufficient_quota' } }, 'QUOTA_EXCEEDED'],
      [429, { error: { message: 'slow down', type: 'requests', code: 'rate_limit_exceeded' } }, 'RATE_LIMITED'],
      [500, { error: { message: 'server', type: 'server_error' } }, 'INTERNAL_ERROR'],
    ];
    for (const [status, body, code] of cases) {
      const { fetch } = mockFetch({ 'POST /v1/responses': () => json(status, body) });
      const err = await createOpenAIAdapter({ getApiKey, fetch })
        .text!.generateText({ model: 'm', prompt: 'p' }, signal())
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ProviderError);
      const n = normalizeError(err);
      expect(n.code).toBe(code);
      expect(JSON.stringify(n.toPayload())).not.toContain(KEY);
    }
  });

  it('maps an aborted request to CANCELLED', async () => {
    const { fetch } = mockFetch({ 'POST /v1/responses': () => new Promise(() => undefined) });
    const ac = new AbortController();
    const p = createOpenAIAdapter({ getApiKey, fetch }).text!.generateText({ model: 'm', prompt: 'p' }, ac.signal);
    setTimeout(() => ac.abort(), 10);
    expect(normalizeError(await p.catch((e: unknown) => e)).code).toBe('CANCELLED');
  });

  it('maps connection refused to a pre-send connection error', async () => {
    const fetch = (async () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('connect'), { code: 'ECONNREFUSED' }) });
    }) as FetchLike;
    const err = await createOpenAIAdapter({ getApiKey, fetch })
      .text!.generateText({ model: 'm', prompt: 'p' }, signal())
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ kind: 'connection', beforeSend: true });
  });

  it('requires a configured key', async () => {
    const a = createOpenAIAdapter({ getApiKey: async () => null, fetch: mockFetch({}).fetch });
    await expect(a.text!.generateText({ model: 'm', prompt: 'p' }, signal())).rejects.toBeInstanceOf(ModelBridgeError);
  });

  it('lists, validates models and tests the connection', async () => {
    const { fetch } = mockFetch({
      'GET /v1/models': () => json(200, { object: 'list', data: [{ id: 'gpt-a', object: 'model', created: 1, owned_by: 'x' }] }),
      'GET /v1/models/gpt-a': () => json(200, { id: 'gpt-a', object: 'model', created: 1, owned_by: 'x' }),
    });
    const a = createOpenAIAdapter({ getApiKey, fetch });
    expect(await a.listModels(signal())).toEqual([{ modelId: 'gpt-a', displayName: null, capabilities: [] }]);
    expect(await a.validateModel('gpt-a', signal())).toBe(true);
    expect(await a.validateModel('nope', signal())).toBe(false);
    expect((await a.testConnection(signal())).ok).toBe(true);
  });

  it('testConnection reports an invalid key without throwing', async () => {
    const { fetch } = mockFetch({ 'GET /v1/models': () => json(401, { error: { message: 'bad key', type: 'invalid_request_error' } }) });
    expect(await createOpenAIAdapter({ getApiKey, fetch }).testConnection(signal())).toMatchObject({
      ok: false,
      errorCode: 'PROVIDER_AUTH_FAILED',
    });
  });
});

describe('Anthropic adapter', () => {
  it('generates text via Messages API with default max_tokens and maps cached usage', async () => {
    const { fetch, calls } = mockFetch({
      'POST /v1/messages': () =>
        json(200, {
          id: 'msg_1',
          type: 'message',
          role: 'assistant',
          model: 'claude-x',
          content: [
            { type: 'text', text: 'Looks ' },
            { type: 'text', text: 'good.' },
          ],
          stop_reason: 'end_turn',
          usage: { input_tokens: 30, output_tokens: 7, cache_read_input_tokens: 10, cache_creation_input_tokens: 0 },
        }),
    });
    const r = await createAnthropicAdapter({ getApiKey, fetch }).text!.generateText(
      { model: 'claude-x', prompt: 'review', system: 'sys' },
      signal(),
    );
    expect(r).toEqual({
      text: 'Looks good.',
      finishReason: 'end_turn',
      usage: { inputTokens: 30, outputTokens: 7, cachedInputTokens: 10, imageCount: null, source: 'provider' },
    });
    expect(calls[0]!.body).toMatchObject({ model: 'claude-x', max_tokens: 4096, system: 'sys' });
    // SDK 1.16 sends the key as a bearer token (older versions used x-api-key).
    expect([calls[0]!.headers.get('x-api-key'), calls[0]!.headers.get('authorization')]).toContain(`Bearer ${KEY}`);
  });

  it('has no image generator', () => {
    expect(createAnthropicAdapter({ getApiKey }).image).toBeUndefined();
  });

  it('marks active discovered models with text/code-review', async () => {
    const { fetch } = mockFetch({
      'GET /v1/models': () =>
        json(200, {
          data: [
            { type: 'model', id: 'claude-a', display_name: 'Claude A', created_at: '2026-01-01T00:00:00Z', lifecycle: 'active' },
            { type: 'model', id: 'claude-old', display_name: 'Old', created_at: '2024-01-01T00:00:00Z', lifecycle: 'retired' },
          ],
          has_more: false,
          first_id: 'claude-a',
          last_id: 'claude-old',
        }),
    });
    expect(await createAnthropicAdapter({ getApiKey, fetch }).listModels(signal())).toEqual([
      { modelId: 'claude-a', displayName: 'Claude A', capabilities: ['text', 'code-review'] },
      { modelId: 'claude-old', displayName: 'Old', capabilities: [] },
    ]);
  });

  it('maps credit balance errors to QUOTA_EXCEEDED', async () => {
    const { fetch } = mockFetch({
      'POST /v1/messages': () =>
        json(400, { type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low to access the Anthropic API.' } }),
    });
    const err = await createAnthropicAdapter({ getApiKey, fetch })
      .text!.generateText({ model: 'm', prompt: 'p' }, signal())
      .catch((e: unknown) => e);
    expect(normalizeError(err).code).toBe('QUOTA_EXCEEDED');
  });
});
