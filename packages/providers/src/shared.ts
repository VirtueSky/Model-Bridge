import { ModelBridgeError, ProviderError, normalizeError, type ConnectionResult, type ProviderId } from '@modelbridge/core';

export type FetchLike = typeof globalThis.fetch;

export interface AdapterOptions {
  /** Reads the provider API key at call time (so key changes apply without restart). */
  getApiKey: () => Promise<string | null>;
  /** Injected for tests (HTTP mock). */
  fetch?: FetchLike;
  /** Test-only override; custom base URLs are not supported in production (SSRF). */
  baseURL?: string;
}

/** SDK timeout well above ModelBridge's own timeouts; our request manager aborts first. */
export const SDK_TIMEOUT_MS = 15 * 60 * 1000;

export async function requireKey(provider: ProviderId, getApiKey: () => Promise<string | null>): Promise<string> {
  const key = await getApiKey();
  if (!key) {
    throw new ModelBridgeError(
      'PROVIDER_AUTH_FAILED',
      `No API key is configured for ${provider}. Ask the user to run \`modelbridge provider set-key ${provider}\`.`,
    );
  }
  return key;
}

const PRE_SEND_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET_BEFORE_SEND']);

function causeCode(err: unknown): string | null {
  let cur: unknown = err;
  for (let i = 0; i < 5 && cur; i++) {
    const code = (cur as { code?: unknown }).code;
    if (typeof code === 'string' && /^E[A-Z_]+$/.test(code)) return code;
    cur = (cur as { cause?: unknown }).cause;
  }
  return null;
}

/**
 * Converts an SDK error (OpenAI or Anthropic share the same error hierarchy
 * shape) into a ProviderError. Messages are SDK-generated and never contain
 * the API key; they are additionally redacted before logging.
 */
export function toProviderError(provider: ProviderId, err: unknown, signal?: AbortSignal): unknown {
  if (err instanceof ModelBridgeError || err instanceof ProviderError) return err;
  if (signal?.aborted) return new ProviderError({ provider, kind: 'abort', message: 'aborted' });
  const e = err as { name?: string; status?: unknown; code?: unknown; type?: unknown; message?: string; error?: unknown };
  // SDKs set `name` to "Error"; the class name identifies the error type.
  const ctorName = (err as { constructor?: { name?: string } } | null)?.constructor?.name ?? '';
  const name = ctorName && ctorName !== 'Error' ? ctorName : (e?.name ?? '');
  if (name === 'APIUserAbortError' || name === 'AbortError') {
    return new ProviderError({ provider, kind: 'abort', message: 'aborted' });
  }
  if (name === 'APIConnectionTimeoutError') return new ProviderError({ provider, kind: 'timeout', message: 'timeout' });
  if (name === 'APIConnectionError') {
    const code = causeCode(err);
    return new ProviderError({
      provider,
      kind: 'connection',
      message: code ?? 'connection error',
      beforeSend: code !== null && PRE_SEND_CODES.has(code),
    });
  }
  if (typeof e?.status === 'number') {
    const body = (e.error ?? {}) as { error?: { type?: string; code?: string }; type?: string; code?: string };
    return new ProviderError({
      provider,
      kind: 'http',
      status: e.status,
      code: typeof e.code === 'string' ? e.code : (body.error?.code ?? body.code ?? null),
      type: typeof e.type === 'string' ? e.type : (body.error?.type ?? body.type ?? null),
      message: typeof e.message === 'string' ? e.message : `HTTP ${e.status}`,
    });
  }
  return err;
}

export async function guard<T>(provider: ProviderId, signal: AbortSignal | undefined, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw toProviderError(provider, err, signal);
  }
}

export async function connectionCheck(provider: ProviderId, fn: () => Promise<unknown>): Promise<ConnectionResult> {
  try {
    await fn();
    return { ok: true, errorCode: null, message: `Connected to the ${provider} API.` };
  } catch (err) {
    const e = normalizeError(err);
    return { ok: false, errorCode: e.code, message: e.message };
  }
}

export const nonNegInt = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.trunc(v) : null;
