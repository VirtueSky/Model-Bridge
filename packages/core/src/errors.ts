/** Normalized error codes exposed to MCP clients (spec: request-lifecycle). */
export const ERROR_CODES = [
  'AUTH_REQUIRED',
  'PERMISSION_DENIED',
  'INVALID_INPUT',
  'MODEL_UNAVAILABLE',
  'CAPABILITY_UNSUPPORTED',
  'PROVIDER_AUTH_FAILED',
  'RATE_LIMITED',
  'QUOTA_EXCEEDED',
  'TIMEOUT',
  'CANCELLED',
  'ARTIFACT_IO_ERROR',
  'INTERNAL_ERROR',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

const DEFAULT_RETRYABLE: Record<ErrorCode, boolean> = {
  AUTH_REQUIRED: false,
  PERMISSION_DENIED: false,
  INVALID_INPUT: false,
  MODEL_UNAVAILABLE: false,
  CAPABILITY_UNSUPPORTED: false,
  PROVIDER_AUTH_FAILED: false,
  RATE_LIMITED: true,
  QUOTA_EXCEEDED: false,
  TIMEOUT: true,
  CANCELLED: false,
  ARTIFACT_IO_ERROR: false,
  INTERNAL_ERROR: false,
};

export interface ErrorPayload {
  code: ErrorCode;
  message: string;
  retryable: boolean;
  request_id: string | null;
}

export class ModelBridgeError extends Error {
  readonly code: ErrorCode;
  readonly retryable: boolean;
  requestId: string | null;

  constructor(code: ErrorCode, message: string, opts: { retryable?: boolean; requestId?: string | null; cause?: unknown } = {}) {
    super(message, opts.cause === undefined ? undefined : { cause: opts.cause });
    this.name = 'ModelBridgeError';
    this.code = code;
    this.retryable = opts.retryable ?? DEFAULT_RETRYABLE[code];
    this.requestId = opts.requestId ?? null;
  }

  toPayload(): ErrorPayload {
    return { code: this.code, message: this.message, retryable: this.retryable, request_id: this.requestId };
  }
}

/** How a provider call failed. `phase` tells whether the request may have reached the provider. */
export type ProviderErrorKind = 'http' | 'connection' | 'timeout' | 'abort';

/** Error thrown by provider adapters; never contains secrets (adapters must not embed keys). */
export class ProviderError extends Error {
  readonly provider: string;
  readonly kind: ProviderErrorKind;
  readonly status: number | null;
  readonly providerCode: string | null;
  readonly providerType: string | null;
  /** True when the failure happened before the request could reach the provider (safe to retry). */
  readonly beforeSend: boolean;

  constructor(opts: {
    provider: string;
    kind: ProviderErrorKind;
    message: string;
    status?: number | null;
    code?: string | null;
    type?: string | null;
    beforeSend?: boolean;
  }) {
    super(opts.message);
    this.name = 'ProviderError';
    this.provider = opts.provider;
    this.kind = opts.kind;
    this.status = opts.status ?? null;
    this.providerCode = opts.code ?? null;
    this.providerType = opts.type ?? null;
    this.beforeSend = opts.beforeSend ?? false;
  }
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && (err.name === 'AbortError' || err.name === 'APIUserAbortError');
}

const QUOTA_HINT = /insufficient_quota|credit balance|billing|quota/i;

function fromProviderError(err: ProviderError): ModelBridgeError {
  const p = err.provider;
  switch (err.kind) {
    case 'abort':
      return new ModelBridgeError('CANCELLED', 'The request was cancelled.');
    case 'timeout':
      return new ModelBridgeError('TIMEOUT', `The ${p} request timed out.`);
    case 'connection':
      return new ModelBridgeError('INTERNAL_ERROR', `Could not reach the ${p} API. Check the network connection.`, {
        retryable: true,
      });
    case 'http':
      break;
  }
  const status = err.status ?? 0;
  const hint = `${err.providerCode ?? ''} ${err.providerType ?? ''} ${err.message}`;
  if (status === 401 || status === 403) {
    return new ModelBridgeError(
      'PROVIDER_AUTH_FAILED',
      `The ${p} API rejected the configured API key. Check or replace the key with \`modelbridge provider set-key ${p}\`.`,
    );
  }
  if (status === 404) {
    return new ModelBridgeError('MODEL_UNAVAILABLE', `The ${p} API reports that the requested model is not available.`);
  }
  if (status === 429) {
    if (QUOTA_HINT.test(hint)) {
      return new ModelBridgeError(
        'QUOTA_EXCEEDED',
        `The ${p} account has no remaining quota or credit. Check billing on the provider's dashboard.`,
      );
    }
    return new ModelBridgeError('RATE_LIMITED', `The ${p} API rate limit was reached. Retry later.`);
  }
  if (status === 400 || status === 422) {
    if (QUOTA_HINT.test(hint)) {
      return new ModelBridgeError(
        'QUOTA_EXCEEDED',
        `The ${p} account has no remaining quota or credit. Check billing on the provider's dashboard.`,
      );
    }
    return new ModelBridgeError('INVALID_INPUT', `The ${p} API rejected the request parameters.`);
  }
  if (status >= 500) {
    // Not auto-retried (may already be billed); the client decides.
    return new ModelBridgeError('INTERNAL_ERROR', `The ${p} API returned a server error (${status}).`, {
      retryable: true,
    });
  }
  return new ModelBridgeError('INTERNAL_ERROR', `The ${p} API returned an unexpected error (${status}).`);
}

/**
 * Maps any thrown value to a {@link ModelBridgeError}. Never copies raw messages
 * from unknown errors into the result, so stack traces or secrets cannot leak.
 */
export function normalizeError(err: unknown, requestId: string | null = null): ModelBridgeError {
  let result: ModelBridgeError;
  if (err instanceof ModelBridgeError) result = err;
  else if (err instanceof ProviderError) result = fromProviderError(err);
  else if (isAbortError(err)) result = new ModelBridgeError('CANCELLED', 'The request was cancelled.');
  else result = new ModelBridgeError('INTERNAL_ERROR', 'An unexpected internal error occurred.', { cause: err });
  if (requestId && !result.requestId) result.requestId = requestId;
  return result;
}
