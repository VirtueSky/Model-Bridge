import { usageSourceOf, type UsageDailyRow, type UsageSource } from '../types.js';

export interface UsageSourceTotals {
  source: UsageSource;
  requestCount: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  imageCount: number;
  unknownUsageCount: number;
}

/**
 * Totals of `usage_daily` rows per source. The source is derived from the
 * provider kind (design D9): CLI session providers are `subscription`,
 * everything else `api`. Both sources are always present.
 */
export function aggregateUsageBySource(rows: readonly UsageDailyRow[]): Record<UsageSource, UsageSourceTotals> {
  const empty = (source: UsageSource): UsageSourceTotals => ({
    source,
    requestCount: 0,
    inputTokens: 0,
    outputTokens: 0,
    cachedInputTokens: 0,
    imageCount: 0,
    unknownUsageCount: 0,
  });
  const out: Record<UsageSource, UsageSourceTotals> = { subscription: empty('subscription'), api: empty('api') };
  for (const r of rows) {
    const t = out[usageSourceOf(r.providerId)];
    t.requestCount += r.requestCount;
    t.inputTokens += r.inputTokens;
    t.outputTokens += r.outputTokens;
    t.cachedInputTokens += r.cachedInputTokens;
    t.imageCount += r.imageCount;
    t.unknownUsageCount += r.unknownUsageCount;
  }
  return out;
}
