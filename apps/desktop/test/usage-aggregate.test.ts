import { describe, expect, it } from 'vitest';
import type { UsageDailyRow } from '@modelbridge/core';
import type { ModelPrice } from '@modelbridge/storage-local';
import { enumerateDays, formatUsd, rowCostScaled, summarize, toMicros } from '../src/main/usage/aggregate.js';

const row = (p: Partial<UsageDailyRow>): UsageDailyRow => ({
  day: '2026-12-01',
  providerId: 'anthropic',
  modelId: 'claude-x',
  clientId: 'cli_a',
  requestCount: 1,
  inputTokens: 0,
  outputTokens: 0,
  cachedInputTokens: 0,
  imageCount: 0,
  unknownUsageCount: 0,
  ...p,
});

const price = (p: Partial<ModelPrice>): ModelPrice => ({
  providerId: 'anthropic',
  modelId: 'claude-x',
  inputPerMtokMicros: 3_000_000,
  outputPerMtokMicros: 15_000_000,
  cachedInputPerMtokMicros: null,
  perImageMicros: null,
  currency: 'USD',
  updatedAt: '2026-12-01T00:00:00Z',
  ...p,
});

const labels = { clientName: (id: string) => ({ cli_a: 'Claude Code', cli_b: 'Codex' })[id] ?? id };

const SAMPLE: UsageDailyRow[] = [
  row({ day: '2026-12-01', clientId: 'cli_a', requestCount: 3, inputTokens: 1000, outputTokens: 200 }),
  row({
    day: '2026-12-01',
    clientId: 'cli_b',
    requestCount: 2,
    inputTokens: 500,
    outputTokens: 100,
    cachedInputTokens: 50,
  }),
  row({
    day: '2026-12-03',
    providerId: 'openai',
    modelId: 'gpt-image',
    clientId: 'cli_a',
    requestCount: 5,
    imageCount: 5,
    unknownUsageCount: 5,
  }),
  row({ day: '2026-12-07', clientId: 'cli_b', requestCount: 1, inputTokens: 10, outputTokens: 20 }),
];

describe('usage summary', () => {
  it('totals match the sample rows and daily buckets cover the whole range', () => {
    const s = summarize(SAMPLE, [], { from: '2026-12-01', to: '2026-12-07', groupBy: 'none' }, labels);
    expect(s.totals).toEqual({
      requests: 11,
      inputTokens: 1510,
      outputTokens: 320,
      cachedInputTokens: 50,
      images: 5,
      unknownUsage: 5,
      cost: null,
    });
    expect(s.daily.map((d) => d.day)).toEqual(enumerateDays('2026-12-01', '2026-12-07'));
    expect(s.daily).toHaveLength(7);
    expect(s.daily.find((d) => d.day === '2026-12-02')).toMatchObject({ requests: 0, inputTokens: 0 });
    const sum = s.daily.reduce((a, d) => a + d.inputTokens + d.outputTokens, 0);
    expect(sum).toBe(1510 + 320);
  });

  it('shows no money without a price table', () => {
    const s = summarize(SAMPLE, [], { from: '2026-12-01', to: '2026-12-07', groupBy: 'client' }, labels);
    expect(s.hasPrices).toBe(false);
    expect(s.totals.cost).toBeNull();
    expect(s.groups.every((g) => g.costMicros === null)).toBe(true);
  });

  it('groups by client, sorted by tokens descending, with names', () => {
    const s = summarize(SAMPLE, [], { from: '2026-12-01', to: '2026-12-07', groupBy: 'client' }, labels);
    expect(s.groups.map((g) => [g.label, g.inputTokens, g.outputTokens, g.requests])).toEqual([
      ['Claude Code', 1000, 200, 8],
      ['Codex', 510, 120, 3],
    ]);
  });

  it('estimates 3 USD/1M input + 15 USD/1M output as 4.50 USD for 1M in / 100k out', () => {
    const rows = [row({ inputTokens: 1_000_000, outputTokens: 100_000 })];
    const s = summarize(
      rows,
      [price({})],
      { from: '2026-12-01', to: '2026-12-01', groupBy: 'model' },
      labels,
    );
    expect(s.totals.cost).toEqual({ micros: 4_500_000, excludedUnknown: 0, unpricedRequests: 0 });
    expect(formatUsd(s.totals.cost!.micros)).toBe('4.50');
    expect(formatUsd(s.totals.cost!.micros, 'vi-VN')).toBe('4,50');
    expect(s.groups[0]!.costMicros).toBe(4_500_000);
  });

  it('excludes unknown-usage requests and counts unpriced models', () => {
    const s = summarize(
      SAMPLE,
      [price({})],
      { from: '2026-12-01', to: '2026-12-07', groupBy: 'none' },
      labels,
    );
    // Only anthropic/claude-x is priced; Anthropic cache reads (50) are extra and use the input price without a cached price.
    expect(s.totals.cost).toEqual({
      micros: toMicros((1510n + 50n) * 3_000_000n + 320n * 15_000_000n),
      excludedUnknown: 5,
      unpricedRequests: 0,
    });
  });

  it('prices cached tokens per provider semantics', () => {
    const p = price({ providerId: 'openai', modelId: 'gpt', cachedInputPerMtokMicros: 1_000_000 });
    // OpenAI: input includes cached → 900k uncached × 3 + 100k cached × 1
    expect(
      toMicros(
        rowCostScaled(
          row({ providerId: 'openai', modelId: 'gpt', inputTokens: 1_000_000, cachedInputTokens: 100_000 }),
          p,
        ),
      ),
    ).toBe(2_800_000);
    // Anthropic: cache reads are separate → 1M × 3 + 100k × 1
    expect(
      toMicros(
        rowCostScaled(row({ inputTokens: 1_000_000, cachedInputTokens: 100_000 }), {
          ...p,
          providerId: 'anthropic',
          modelId: 'claude-x',
        }),
      ),
    ).toBe(3_100_000);
  });

  it('adds a per-image price', () => {
    const p = price({
      providerId: 'openai',
      modelId: 'gpt-image',
      inputPerMtokMicros: 0,
      outputPerMtokMicros: 0,
      perImageMicros: 40_000,
    });
    const s = summarize(SAMPLE, [p], { from: '2026-12-01', to: '2026-12-07', groupBy: 'none' }, labels);
    expect(s.totals.cost?.micros).toBe(200_000);
    expect(s.totals.cost?.unpricedRequests).toBe(6);
  });
});

describe('subscription usage (add-cli-account-providers 8.5)', () => {
  it('50 codex-cli requests / 200k tokens show under Subscription with no money, even if a price exists', () => {
    const rows = [
      row({ providerId: 'codex-cli', modelId: 'default', requestCount: 50, inputTokens: 150_000, outputTokens: 50_000 }),
      row({ requestCount: 2, inputTokens: 1_000_000, outputTokens: 100_000 }),
    ];
    const prices = [price({}), price({ providerId: 'codex-cli', modelId: 'default' })];
    const s = summarize(rows, prices, { from: '2026-12-01', to: '2026-12-01', groupBy: 'provider' }, labels);
    expect(s.bySource.subscription).toMatchObject({ requests: 50, inputTokens: 150_000, outputTokens: 50_000 });
    expect(s.bySource.api).toMatchObject({ requests: 2 });
    // Only the API row is priced: 3 + 1.5 USD.
    expect(s.totals.cost).toMatchObject({ micros: 4_500_000, unpricedRequests: 0 });
    const sub = s.groups.find((g) => g.key === 'codex-cli')!;
    expect(sub).toMatchObject({ source: 'subscription', costMicros: null });
    expect(s.groups.find((g) => g.key === 'anthropic')).toMatchObject({ source: 'api', costMicros: 4_500_000 });
  });

  it('subscription-only usage never produces a cost and is not counted as unpriced', () => {
    const rows = [row({ providerId: 'claude-cli', modelId: 'default', requestCount: 3, inputTokens: 10 })];
    const s = summarize(rows, [price({})], { from: '2026-12-01', to: '2026-12-01', groupBy: 'client' }, labels);
    expect(s.totals.cost).toBeNull();
    expect(s.groups[0]!.source).toBe('subscription');
  });
});
