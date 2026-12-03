import { ModelBridgeError, ProviderError, normalizeError } from '../errors.js';
import type { Clock, IdGenerator, RequestRepo, SettingsRepo } from '../ports.js';
import { redactor } from '../redact.js';
import type { AgentMode, NormalizedUsage, ProviderId, RequestState, ToolName } from '../types.js';
import { ClientRateLimiter, ConcurrencyLimiter } from './limits.js';

const CONTENT_MAX_CHARS = 20_000;
const PRE_SEND_RETRIES = 2;

export interface RequestContext {
  readonly requestId: string;
  /** Aborted on client cancellation, timeout or server shutdown. */
  readonly signal: AbortSignal;
  setState(state: Extract<RequestState, 'validating' | 'authorized'>): void;
  setRoute(providerId: ProviderId, modelId: string): void;
  setUsage(usage: NormalizedUsage): void;
  /** delegate_task metadata (workspace id, agent mode); stored even when content logging is off. */
  setAgent(workspaceId: string | null, mode: AgentMode): void;
  /** Records prompt/response only when content logging is opted in. Always redacted. */
  recordContent(input: string, output: string | null): void;
  /**
   * Waits for a concurrency slot for `providerId`, marks the request running
   * and calls the provider. Failures that happen before the request reaches
   * the provider are retried a bounded number of times; nothing else is.
   */
  callProvider<T>(providerId: ProviderId, fn: (signal: AbortSignal) => Promise<T>): Promise<T>;
}

export interface ExecuteOptions {
  clientId: string;
  tool: ToolName;
  timeoutMs: number;
  /** Cancellation signal from the transport (client disconnect). */
  signal?: AbortSignal;
  /** JSON-RPC request id, used to map `notifications/cancelled`. */
  externalId?: string | number | null;
}

interface Active {
  clientId: string;
  externalId: string | null;
  controller: AbortController;
}

type Outcome<T> = { kind: 'ok'; value: T } | { kind: 'error'; error: unknown };

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const t = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        reject(signal.reason);
      },
      { once: true },
    );
  });

function localDay(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

class TimeoutReason extends Error {
  constructor() {
    super('timeout');
    this.name = 'TimeoutReason';
  }
}
class CancelReason extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CancelReason';
  }
}

/** Request lifecycle, limits, cancellation, history and usage (spec: request-lifecycle). */
export class RequestManager {
  readonly limiter: ConcurrencyLimiter;
  private readonly rate: ClientRateLimiter;
  private readonly active = new Map<string, Active>();
  private accepting = true;

  constructor(
    private readonly requests: RequestRepo,
    private readonly settings: SettingsRepo,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {
    this.limiter = new ConcurrencyLimiter(() => this.settings.get());
    this.rate = new ClientRateLimiter(() => this.settings.get().rateLimitPerMinute, clock);
  }

  get activeCount(): number {
    return this.active.size;
  }

  get isAccepting(): boolean {
    return this.accepting;
  }

  /** Runs one tool call through the full lifecycle. Throws a normalized ModelBridgeError on failure. */
  async execute<T>(opts: ExecuteOptions, body: (ctx: RequestContext) => Promise<T>): Promise<{ requestId: string; value: T; durationMs: number }> {
    if (!this.accepting) {
      throw new ModelBridgeError('INTERNAL_ERROR', 'ModelBridge is shutting down; retry after it restarts.', { retryable: true });
    }
    const requestId = this.ids.requestId();
    const started = this.clock.now();
    this.requests.insert({
      id: requestId,
      clientId: opts.clientId,
      tool: opts.tool,
      providerId: null,
      modelId: null,
      state: 'pending',
      startedAt: started.toISOString(),
      finishedAt: null,
      durationMs: null,
      usage: null,
      errorCode: null,
      content: null,
    });

    const controller = new AbortController();
    const signal = controller.signal;
    const onExternalAbort = () => controller.abort(new CancelReason('client cancelled'));
    if (opts.signal?.aborted) onExternalAbort();
    opts.signal?.addEventListener('abort', onExternalAbort, { once: true });
    const timer = setTimeout(() => controller.abort(new TimeoutReason()), opts.timeoutMs);
    this.active.set(requestId, {
      clientId: opts.clientId,
      externalId: opts.externalId === undefined || opts.externalId === null ? null : String(opts.externalId),
      controller,
    });

    let route: { providerId: ProviderId; modelId: string } | null = null;
    let usage: NormalizedUsage | null = null;
    let content: { input: string; output: string | null } | null = null;
    let agent: { workspaceId: string | null; mode: AgentMode } | null = null;
    const releases: (() => void)[] = [];
    const settings = this.settings.get();

    const ctx: RequestContext = {
      requestId,
      signal,
      setState: (state) => this.requests.updateState(requestId, state),
      setRoute: (providerId, modelId) => {
        route = { providerId, modelId };
      },
      setUsage: (u) => {
        usage = u;
      },
      setAgent: (workspaceId, mode) => {
        agent = { workspaceId, mode };
      },
      recordContent: (input, output) => {
        if (!settings.storeContent) return;
        content = {
          input: redactor.redact(input).slice(0, CONTENT_MAX_CHARS),
          output: output === null ? null : redactor.redact(output).slice(0, CONTENT_MAX_CHARS),
        };
      },
      callProvider: async (providerId, fn) => {
        const release = await this.limiter.acquire(providerId, signal);
        releases.push(release);
        this.requests.updateState(requestId, 'running');
        for (let attempt = 0; ; attempt++) {
          try {
            return await fn(signal);
          } catch (err) {
            const retryable = err instanceof ProviderError && err.beforeSend && attempt < PRE_SEND_RETRIES && !signal.aborted;
            if (!retryable) throw err;
            await sleep(200 * 2 ** attempt, signal);
          }
        }
      },
    };

    // Settle exactly once: whichever of (body finishes, abort fires) comes first wins.
    const aborted = new Promise<Outcome<T>>((resolve) => {
      if (signal.aborted) resolve({ kind: 'error', error: signal.reason });
      else signal.addEventListener('abort', () => resolve({ kind: 'error', error: signal.reason }), { once: true });
    });
    const run = (async (): Promise<Outcome<T>> => {
      if (!this.rate.tryTake(opts.clientId)) {
        return {
          kind: 'error',
          error: new ModelBridgeError('RATE_LIMITED', 'This client exceeded its request rate limit. Retry in a minute.'),
        };
      }
      try {
        return { kind: 'ok', value: await body(ctx) };
      } catch (error) {
        return { kind: 'error', error };
      }
    })();
    const outcome = await Promise.race([run, aborted]);

    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onExternalAbort);
    for (const r of releases) r();
    // Late completions of an aborted body must still release their slots.
    void run.then(() => {
      for (const r of releases) r();
    });
    this.active.delete(requestId);
    if (!signal.aborted) controller.abort(new CancelReason('settled'));

    const finished = this.clock.now();
    const durationMs = Math.max(0, finished.getTime() - started.getTime());
    let state: RequestState;
    let error: ModelBridgeError | null = null;
    if (outcome.kind === 'ok') state = 'completed';
    else {
      const reason = outcome.error;
      if (reason instanceof TimeoutReason) {
        error = new ModelBridgeError('TIMEOUT', `The request exceeded the ${Math.round(opts.timeoutMs / 1000)}s timeout.`);
        state = 'timed_out';
      } else if (reason instanceof CancelReason) {
        error = new ModelBridgeError('CANCELLED', `The request was cancelled (${reason.message}).`);
        state = 'cancelled';
      } else {
        error = normalizeError(reason);
        state = error.code === 'CANCELLED' ? 'cancelled' : error.code === 'TIMEOUT' ? 'timed_out' : 'failed';
      }
      error.requestId = requestId;
    }

    const finalRoute = route as { providerId: ProviderId; modelId: string } | null;
    const finalAgent = agent as { workspaceId: string | null; mode: AgentMode } | null;
    this.requests.finish(requestId, {
      state,
      finishedAt: finished.toISOString(),
      durationMs,
      usage,
      errorCode: error?.code ?? null,
      providerId: finalRoute?.providerId ?? null,
      modelId: finalRoute?.modelId ?? null,
      content,
      usageDay: localDay(finished),
      ...(finalAgent ? { workspaceId: finalAgent.workspaceId, agentMode: finalAgent.mode } : {}),
    });

    if (error) throw error;
    return { requestId, value: (outcome as { kind: 'ok'; value: T }).value, durationMs };
  }

  /** Best-effort mapping of a legacy `notifications/cancelled` to a running request. */
  cancelByExternalId(clientId: string, externalId: string | number): boolean {
    const key = String(externalId);
    for (const a of this.active.values()) {
      if (a.clientId === clientId && a.externalId === key) {
        a.controller.abort(new CancelReason('client cancelled'));
        return true;
      }
    }
    return false;
  }

  /** Stops accepting new requests; waits up to `deadlineMs`, then cancels the rest. */
  async shutdown(deadlineMs: number): Promise<void> {
    this.accepting = false;
    const until = Date.now() + deadlineMs;
    while (this.active.size > 0 && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
    for (const a of this.active.values()) a.controller.abort(new CancelReason('server shutting down'));
    const hard = Date.now() + 2000;
    while (this.active.size > 0 && Date.now() < hard) await new Promise((r) => setTimeout(r, 20));
  }

  /** Deletes history rows older than the retention period. Usage aggregates are kept. */
  pruneHistory(): number {
    const days = this.settings.get().historyRetentionDays;
    const before = new Date(this.clock.now().getTime() - days * 86_400_000).toISOString();
    return this.requests.pruneOlderThan(before);
  }
}
