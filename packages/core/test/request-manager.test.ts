import { describe, expect, it, vi } from 'vitest';
import { ProviderError, type ModelBridgeError, type NormalizedUsage } from '../src/index.js';
import { ClientRateLimiter, ConcurrencyLimiter } from '../src/services/limits.js';
import { RequestManager } from '../src/services/request-manager.js';
import { FakeClock, MemRequests, MemSettings, SeqIds } from './fakes.js';

const usage = (over: Partial<NormalizedUsage> = {}): NormalizedUsage => ({
  inputTokens: 10,
  outputTokens: 5,
  cachedInputTokens: null,
  imageCount: null,
  source: 'provider',
  ...over,
});

function setup() {
  const requests = new MemRequests();
  const settings = new MemSettings();
  const clock = new FakeClock();
  const rm = new RequestManager(requests, settings, new SeqIds(), clock);
  return { requests, settings, clock, rm };
}

const opts = (over: Partial<Parameters<RequestManager['execute']>[0]> = {}) => ({
  clientId: 'cli_1',
  tool: 'generate_text' as const,
  timeoutMs: 5000,
  ...over,
});

const deferred = <T>() => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
};

describe('ConcurrencyLimiter', () => {
  it('queues beyond the limit and rejects when the queue is full', async () => {
    const lim = new ConcurrencyLimiter(() => ({ maxConcurrency: 1, perProviderConcurrency: 1, queueSize: 1 }));
    const s = new AbortController().signal;
    const r1 = await lim.acquire('openai', s);
    const p2 = lim.acquire('openai', s);
    await expect(lim.acquire('openai', s)).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    r1();
    const r2 = await p2;
    r2();
    expect(lim.active).toBe(0);
  });

  it('applies the per-provider limit independently', async () => {
    const lim = new ConcurrencyLimiter(() => ({ maxConcurrency: 2, perProviderConcurrency: 1, queueSize: 5 }));
    const s = new AbortController().signal;
    await lim.acquire('openai', s);
    let queued = false;
    void lim.acquire('openai', s).then(() => (queued = true));
    await expect(lim.acquire('anthropic', s)).resolves.toBeTypeOf('function');
    expect(queued).toBe(false);
    expect(lim.queued).toBe(1);
  });
});

describe('ClientRateLimiter', () => {
  it('limits each client independently and refills over time', () => {
    const clock = new FakeClock();
    const rl = new ClientRateLimiter(() => 2, clock);
    expect(rl.tryTake('a')).toBe(true);
    expect(rl.tryTake('a')).toBe(true);
    expect(rl.tryTake('a')).toBe(false);
    expect(rl.tryTake('b')).toBe(true);
    clock.advance(30_000);
    expect(rl.tryTake('a')).toBe(true);
  });
});

describe('RequestManager', () => {
  it('completes a request, records history metadata and usage', async () => {
    const { rm, requests } = setup();
    const { requestId, value } = await rm.execute(opts(), async (ctx) => {
      ctx.setRoute('anthropic', 'claude-x');
      const r = await ctx.callProvider('anthropic', async () => 'hello');
      ctx.setUsage(usage());
      ctx.recordContent('secret prompt', 'secret answer');
      return r;
    });
    expect(value).toBe('hello');
    const rec = requests.get(requestId)!;
    expect(rec).toMatchObject({ state: 'completed', providerId: 'anthropic', modelId: 'claude-x', errorCode: null });
    expect(rec.content).toBeNull(); // content logging is off by default
    expect(JSON.stringify(rec)).not.toContain('secret prompt');
    expect(requests.usage).toEqual([expect.objectContaining({ requestCount: 1, inputTokens: 10, outputTokens: 5 })]);
  });

  it('stores redacted content only when opted in', async () => {
    const { rm, requests, settings } = setup();
    settings.update({ storeContent: true });
    const { requestId } = await rm.execute(opts(), async (ctx) => {
      ctx.recordContent('key sk-proj-AAAAAAAAAAAAAAAAAAAA1234 please', 'ok');
      return 1;
    });
    expect(requests.get(requestId)!.content?.input).toBe('key [REDACTED] please');
  });

  it('times out, aborts the provider call and records timed_out', async () => {
    const { rm, requests } = setup();
    let providerSignal: AbortSignal | null = null;
    const err = await rm
      .execute(opts({ timeoutMs: 30 }), (ctx) =>
        ctx.callProvider('openai', (signal) => {
          providerSignal = signal;
          return new Promise(() => undefined);
        }),
      )
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'TIMEOUT' });
    expect((err as ModelBridgeError).requestId).toMatch(/^req_/);
    expect(providerSignal!.aborted).toBe(true);
    expect([...requests.rows.values()][0]!.state).toBe('timed_out');
  });

  it('cancels a queued request without ever calling the provider', async () => {
    const { rm, requests, settings } = setup();
    settings.update({ maxConcurrency: 1 });
    const gate = deferred<string>();
    const first = rm.execute(opts(), (ctx) => ctx.callProvider('openai', () => gate.promise));
    const provider = vi.fn(async () => 'never');
    const client = new AbortController();
    const second = rm.execute(opts({ signal: client.signal }), (ctx) => ctx.callProvider('openai', provider));
    await new Promise((r) => setTimeout(r, 10));
    client.abort();
    await expect(second).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(provider).not.toHaveBeenCalled();
    gate.resolve('done');
    await expect(first).resolves.toMatchObject({ value: 'done' });
    expect([...requests.rows.values()].map((r) => r.state).sort()).toEqual(['cancelled', 'completed']);
  });

  it('records usage of a cancelled request when the provider already reported it', async () => {
    const { rm, requests } = setup();
    const client = new AbortController();
    const p = rm.execute(opts({ signal: client.signal }), async (ctx) => {
      ctx.setRoute('openai', 'gpt-image-x');
      ctx.setUsage(usage({ imageCount: 1, inputTokens: null, outputTokens: null, source: 'unknown' }));
      return new Promise(() => undefined);
    });
    await new Promise((r) => setTimeout(r, 5));
    client.abort();
    await expect(p).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(requests.usage[0]).toMatchObject({ imageCount: 1, unknownUsageCount: 1 });
  });

  it('settles exactly once when completion and cancellation race', async () => {
    const { rm, requests } = setup();
    const client = new AbortController();
    const p = rm.execute(opts({ signal: client.signal }), async () => {
      client.abort();
      return 'result';
    });
    const outcome = await p.then(
      (v) => ({ ok: true, v }),
      (e: unknown) => ({ ok: false, e }),
    );
    const rec = [...requests.rows.values()][0]!;
    expect(['completed', 'cancelled']).toContain(rec.state);
    expect(outcome.ok).toBe(rec.state === 'completed');
  });

  it('cancels via a legacy notifications/cancelled id', async () => {
    const { rm } = setup();
    const p = rm.execute(opts({ externalId: 7 }), (ctx) => ctx.callProvider('openai', () => new Promise(() => undefined)));
    await new Promise((r) => setTimeout(r, 5));
    expect(rm.cancelByExternalId('other-client', 7)).toBe(false);
    expect(rm.cancelByExternalId('cli_1', 7)).toBe(true);
    await expect(p).rejects.toMatchObject({ code: 'CANCELLED' });
  });

  it('does not retry provider errors after the request was sent (e.g. 5xx)', async () => {
    const { rm } = setup();
    const fn = vi.fn(async () => {
      throw new ProviderError({ provider: 'openai', kind: 'http', status: 500, message: 'boom' });
    });
    await expect(rm.execute(opts(), (ctx) => ctx.callProvider('openai', fn))).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
      retryable: true,
    });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('retries failures that happened before the request was sent, with a bound', async () => {
    const { rm } = setup();
    const fn = vi.fn(async () => {
      throw new ProviderError({ provider: 'openai', kind: 'connection', message: 'ECONNREFUSED', beforeSend: true });
    });
    await expect(rm.execute(opts(), (ctx) => ctx.callProvider('openai', fn))).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('rejects requests over the client rate limit', async () => {
    const { rm, settings } = setup();
    settings.update({ rateLimitPerMinute: 1 });
    await rm.execute(opts(), async () => 1);
    await expect(rm.execute(opts(), async () => 1)).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    await expect(rm.execute(opts({ clientId: 'cli_2' }), async () => 1)).resolves.toBeTruthy();
  });

  it('maps unexpected exceptions to INTERNAL_ERROR without details', async () => {
    const { rm } = setup();
    const err = await rm
      .execute(opts(), async () => {
        throw new Error('db password=hunter2 at C:\\x.ts:1');
      })
      .catch((e: unknown) => e);
    expect((err as ModelBridgeError).toPayload()).toMatchObject({ code: 'INTERNAL_ERROR', message: 'An unexpected internal error occurred.' });
  });

  it('shutdown drains then cancels and refuses new requests', async () => {
    const { rm } = setup();
    const p = rm.execute(opts(), (ctx) => ctx.callProvider('openai', () => new Promise(() => undefined)));
    const settled = p.then(
      () => null,
      (e: unknown) => e,
    );
    await new Promise((r) => setTimeout(r, 5));
    await rm.shutdown(30);
    expect(await settled).toMatchObject({ code: 'CANCELLED' });
    await expect(rm.execute(opts(), async () => 1)).rejects.toThrow(/shutting down/);
  });

  it('prunes history older than retention but keeps usage aggregates', async () => {
    const { rm, requests, clock } = setup();
    await rm.execute(opts(), async (ctx) => {
      ctx.setRoute('openai', 'm');
      ctx.setUsage(usage());
      return 1;
    });
    clock.advance(31 * 86_400_000);
    expect(rm.pruneHistory()).toBe(1);
    expect(requests.rows.size).toBe(0);
    expect(requests.usage[0]!.inputTokens).toBe(10);
  });
});
