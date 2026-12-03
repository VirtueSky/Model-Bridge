import { ModelBridgeError } from '../errors.js';
import type { Clock } from '../ports.js';
import { PROVIDER_KIND, type ProviderKind } from '../types.js';

export interface LimitConfig {
  maxConcurrency: number;
  perProviderConcurrency: number;
  /** Per-provider limit for CLI session providers; falls back to `perProviderConcurrency`. */
  cliConcurrency?: number;
  queueSize: number;
}

const kindOf = (provider: string): ProviderKind | undefined => (PROVIDER_KIND as Record<string, ProviderKind | undefined>)[provider];

interface Waiter {
  provider: string;
  resolve: (release: () => void) => void;
  reject: (err: unknown) => void;
  cleanup: () => void;
}

/**
 * Global + per-provider concurrency limiter with a bounded FIFO queue.
 * A full queue rejects immediately with RATE_LIMITED.
 */
export class ConcurrencyLimiter {
  private running = 0;
  private readonly perProvider = new Map<string, number>();
  private readonly queue: Waiter[] = [];

  constructor(private readonly config: () => LimitConfig) {}

  get active(): number {
    return this.running;
  }

  get queued(): number {
    return this.queue.length;
  }

  private canRun(provider: string): boolean {
    const c = this.config();
    const perProvider =
      kindOf(provider) === 'cli-session' ? (c.cliConcurrency ?? c.perProviderConcurrency) : c.perProviderConcurrency;
    return this.running < c.maxConcurrency && (this.perProvider.get(provider) ?? 0) < perProvider;
  }

  private take(provider: string): () => void {
    this.running++;
    this.perProvider.set(provider, (this.perProvider.get(provider) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.running--;
      this.perProvider.set(provider, (this.perProvider.get(provider) ?? 1) - 1);
      this.pump();
    };
  }

  private pump(): void {
    for (let i = 0; i < this.queue.length; ) {
      const w = this.queue[i]!;
      if (this.canRun(w.provider)) {
        this.queue.splice(i, 1);
        w.cleanup();
        w.resolve(this.take(w.provider));
      } else i++;
    }
  }

  acquire(provider: string, signal: AbortSignal): Promise<() => void> {
    if (signal.aborted) return Promise.reject(signal.reason);
    // FIFO per provider: run now if there is capacity and nobody for this provider is waiting ahead.
    if (this.canRun(provider) && !this.queue.some((w) => w.provider === provider)) {
      return Promise.resolve(this.take(provider));
    }
    if (this.queue.length >= this.config().queueSize) {
      return Promise.reject(
        new ModelBridgeError('RATE_LIMITED', 'ModelBridge is busy: too many requests are already queued. Retry shortly.'),
      );
    }
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        const idx = this.queue.indexOf(waiter);
        if (idx >= 0) this.queue.splice(idx, 1);
        reject(signal.reason);
      };
      const waiter: Waiter = {
        provider,
        resolve,
        reject,
        cleanup: () => signal.removeEventListener('abort', onAbort),
      };
      signal.addEventListener('abort', onAbort, { once: true });
      this.queue.push(waiter);
    });
  }
}

/** Per-client token bucket: `perMinute` requests, refilled continuously. */
export class ClientRateLimiter {
  private readonly buckets = new Map<string, { tokens: number; at: number }>();

  constructor(
    private readonly perMinute: () => number,
    private readonly clock: Clock,
  ) {}

  tryTake(clientId: string): boolean {
    const capacity = Math.max(1, this.perMinute());
    const now = this.clock.now().getTime();
    const b = this.buckets.get(clientId) ?? { tokens: capacity, at: now };
    const refill = ((now - b.at) / 60_000) * capacity;
    b.tokens = Math.min(capacity, b.tokens + refill);
    b.at = now;
    if (b.tokens < 1) {
      this.buckets.set(clientId, b);
      return false;
    }
    b.tokens -= 1;
    this.buckets.set(clientId, b);
    return true;
  }
}
