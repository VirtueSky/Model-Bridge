// Usage aggregation over `usage_daily` rows (design D6). Pure functions, unit
// tested in test/usage-aggregate.test.ts. Money is integer micro-USD; token
// costs are summed exactly as BigInt (tokens × micro-USD per 1M tokens) and
// divided once at the end.
import { usageSourceOf, type UsageDailyRow } from '@modelbridge/core';
import type { ModelPrice } from '@modelbridge/storage-local';
import type { UsageQuery, UsageSummaryView, UsageTotalsView } from '../../shared/ipc.js';

const MTOK = 1_000_000n;

export interface Labels {
  clientName(id: string): string;
}

const emptyTotals = (): UsageTotalsView => ({
  requests: 0,
  inputTokens: 0,
  outputTokens: 0,
  cachedInputTokens: 0,
  images: 0,
  unknownUsage: 0,
});

function add(t: UsageTotalsView, r: UsageDailyRow): void {
  t.requests += r.requestCount;
  t.inputTokens += r.inputTokens;
  t.outputTokens += r.outputTokens;
  t.cachedInputTokens += r.cachedInputTokens;
  t.images += r.imageCount;
  t.unknownUsage += r.unknownUsageCount;
}

const priceKey = (providerId: string, modelId: string) => `${providerId}\u0000${modelId}`;

/**
 * Cost of one aggregate row in micro-USD × 1M (exact). Providers report cached
 * input differently: OpenAI's input_tokens include cached tokens, Anthropic's
 * exclude cache reads. Without a cached price, cached tokens use the input price.
 */
export function rowCostScaled(r: UsageDailyRow, p: ModelPrice): bigint {
  const input = BigInt(r.inputTokens);
  const cached = BigInt(r.cachedInputTokens);
  const cachedPrice = BigInt(p.cachedInputPerMtokMicros ?? p.inputPerMtokMicros);
  const uncached = r.providerId === 'openai' ? (input > cached ? input - cached : 0n) : input;
  const cachedBilled = r.providerId === 'openai' ? (input > cached ? cached : input) : cached;
  let scaled =
    uncached * BigInt(p.inputPerMtokMicros) +
    cachedBilled * cachedPrice +
    BigInt(r.outputTokens) * BigInt(p.outputPerMtokMicros);
  if (p.perImageMicros !== null) scaled += BigInt(r.imageCount) * BigInt(p.perImageMicros) * MTOK;
  return scaled;
}

/** Rounds micro-USD × 1M to whole micro-USD (half up). */
export const toMicros = (scaled: bigint): number => Number((scaled + MTOK / 2n) / MTOK);

/** Formats micro-USD as USD with 2 decimals (or more for tiny amounts). */
export function formatUsd(micros: number, locale = 'en-US'): string {
  const usd = micros / 1_000_000;
  const digits = usd !== 0 && Math.abs(usd) < 0.01 ? 4 : 2;
  return new Intl.NumberFormat(locale, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(usd);
}

export function enumerateDays(from: string, to: string): string[] {
  const out: string[] = [];
  const d = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  for (let i = 0; d <= end && i < 3660; i++) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

export function summarize(
  rows: UsageDailyRow[],
  prices: ModelPrice[],
  query: Pick<UsageQuery, 'from' | 'to' | 'groupBy'>,
  labels: Labels,
): Omit<UsageSummaryView, 'options'> {
  const priceMap = new Map(prices.map((p) => [priceKey(p.providerId, p.modelId), p]));
  const hasPrices = prices.length > 0;

  const totals = emptyTotals();
  const bySource = { subscription: emptyTotals(), api: emptyTotals() };
  let costScaled = 0n;
  let pricedAny = false;
  let unpricedRequests = 0;
  const daily = new Map<string, UsageTotalsView>(
    enumerateDays(query.from, query.to).map((d) => [d, emptyTotals()]),
  );
  const groups = new Map<
    string,
    { label: string; totals: UsageTotalsView; scaled: bigint; priced: boolean; sources: Set<string> }
  >();

  for (const r of rows) {
    add(totals, r);
    const source = usageSourceOf(r.providerId);
    add(bySource[source], r);
    const day = daily.get(r.day);
    if (day) add(day, r);
    // Subscription usage (CLI session providers) is never turned into money.
    const price = source === 'api' ? priceMap.get(priceKey(r.providerId, r.modelId)) : undefined;
    const scaled = price ? rowCostScaled(r, price) : 0n;
    if (price) {
      pricedAny = true;
      costScaled += scaled;
    } else if (source === 'api') {
      unpricedRequests += r.requestCount - r.unknownUsageCount;
    }
    if (query.groupBy !== 'none') {
      const key =
        query.groupBy === 'provider'
          ? r.providerId
          : query.groupBy === 'model'
            ? `${r.providerId}/${r.modelId}`
            : r.clientId;
      const label = query.groupBy === 'client' ? labels.clientName(r.clientId) : key;
      let g = groups.get(key);
      if (!g) {
        g = { label, totals: emptyTotals(), scaled: 0n, priced: false, sources: new Set() };
        groups.set(key, g);
      }
      add(g.totals, r);
      g.sources.add(source);
      if (price) {
        g.scaled += scaled;
        g.priced = true;
      }
    }
  }

  const groupList = [...groups.entries()]
    .map(([key, g]) => ({
      key,
      label: g.label,
      ...g.totals,
      source: g.sources.size === 1 ? ([...g.sources][0] as 'subscription' | 'api') : ('mixed' as const),
      costMicros: hasPrices && g.priced ? toMicros(g.scaled) : null,
    }))
    .sort(
      (a, b) =>
        b.inputTokens + b.outputTokens - (a.inputTokens + a.outputTokens) ||
        b.requests - a.requests ||
        a.label.localeCompare(b.label),
    );

  return {
    totals: {
      ...totals,
      cost:
        hasPrices && pricedAny
          ? { micros: toMicros(costScaled), excludedUnknown: totals.unknownUsage, unpricedRequests }
          : null,
    },
    bySource,
    daily: [...daily.entries()].map(([d, t]) => ({ day: d, ...t })),
    groups: groupList,
    hasPrices,
  };
}

/** Local calendar day (YYYY-MM-DD), matching how the server attributes usage. */
export function localDay(d: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
