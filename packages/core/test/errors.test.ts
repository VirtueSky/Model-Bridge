import { describe, expect, it } from 'vitest';
import { ModelBridgeError, ProviderError, normalizeError } from '../src/errors.js';

const http = (status: number, extra: Partial<{ code: string; type: string; message: string }> = {}) =>
  new ProviderError({ provider: 'openai', kind: 'http', status, message: extra.message ?? 'x', ...extra });

describe('normalizeError', () => {
  it.each([
    [401, 'PROVIDER_AUTH_FAILED', false],
    [403, 'PROVIDER_AUTH_FAILED', false],
    [404, 'MODEL_UNAVAILABLE', false],
    [429, 'RATE_LIMITED', true],
    [400, 'INVALID_INPUT', false],
    [500, 'INTERNAL_ERROR', true],
    [503, 'INTERNAL_ERROR', true],
  ] as const)('maps HTTP %i to %s', (status, code, retryable) => {
    const e = normalizeError(http(status), 'req_1');
    expect(e.code).toBe(code);
    expect(e.retryable).toBe(retryable);
    expect(e.requestId).toBe('req_1');
  });

  it('maps insufficient_quota 429 to QUOTA_EXCEEDED', () => {
    expect(normalizeError(http(429, { code: 'insufficient_quota' })).code).toBe('QUOTA_EXCEEDED');
  });

  it('maps Anthropic credit balance 400 to QUOTA_EXCEEDED', () => {
    const e = normalizeError(http(400, { message: 'Your credit balance is too low' }));
    expect(e.code).toBe('QUOTA_EXCEEDED');
  });

  it('maps timeout, abort and connection errors', () => {
    expect(normalizeError(new ProviderError({ provider: 'anthropic', kind: 'timeout', message: 't' })).code).toBe(
      'TIMEOUT',
    );
    expect(normalizeError(new ProviderError({ provider: 'anthropic', kind: 'abort', message: 'a' })).code).toBe(
      'CANCELLED',
    );
    const conn = normalizeError(new ProviderError({ provider: 'openai', kind: 'connection', message: 'c' }));
    expect(conn.code).toBe('INTERNAL_ERROR');
    expect(conn.retryable).toBe(true);
    const abort = new Error('aborted');
    abort.name = 'AbortError';
    expect(normalizeError(abort).code).toBe('CANCELLED');
  });

  it('never leaks messages of unknown errors', () => {
    const e = normalizeError(new Error('secret sk-abc at /home/x/file.ts:10'), 'req_2');
    expect(e.code).toBe('INTERNAL_ERROR');
    expect(e.message).not.toContain('sk-abc');
    expect(e.toPayload()).toEqual({
      code: 'INTERNAL_ERROR',
      message: 'An unexpected internal error occurred.',
      retryable: false,
      request_id: 'req_2',
    });
  });

  it('passes ModelBridgeError through', () => {
    const original = new ModelBridgeError('PERMISSION_DENIED', 'no');
    expect(normalizeError(original)).toBe(original);
  });
});
