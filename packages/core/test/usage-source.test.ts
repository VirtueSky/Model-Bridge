import { describe, expect, it } from 'vitest';
import { aggregateUsageBySource, type UsageDailyRow } from '../src/index.js';

const row = (providerId: string, over: Partial<UsageDailyRow> = {}): UsageDailyRow => ({
  day: '2026-12-03',
  providerId,
  modelId: 'm',
  clientId: 'c',
  requestCount: 1,
  inputTokens: 100,
  outputTokens: 10,
  cachedInputTokens: 0,
  imageCount: 0,
  unknownUsageCount: 0,
  ...over,
});

describe('aggregateUsageBySource', () => {
  it('splits subscription (CLI) from API usage', () => {
    const t = aggregateUsageBySource([
      row('codex-cli', { requestCount: 30, inputTokens: 150_000, outputTokens: 30_000 }),
      row('claude-cli', { requestCount: 20, inputTokens: 15_000, outputTokens: 5_000, unknownUsageCount: 2 }),
      row('openai', { requestCount: 3, imageCount: 2 }),
      row('anthropic'),
    ]);
    expect(t.subscription).toMatchObject({ requestCount: 50, inputTokens: 165_000, outputTokens: 35_000, unknownUsageCount: 2 });
    expect(t.subscription.inputTokens + t.subscription.outputTokens).toBe(200_000);
    expect(t.api).toMatchObject({ requestCount: 4, inputTokens: 200, imageCount: 2 });
  });

  it('returns both sources with zeros for no data', () => {
    const t = aggregateUsageBySource([]);
    expect(t.api.requestCount).toBe(0);
    expect(t.subscription.requestCount).toBe(0);
  });
});
