// Usage CSV (spec usage-dashboard: CSV export). Pure; used by the export worker.
// Only aggregate numbers and names — never prompts, keys or tokens.
import type { UsageDailyRow } from '@modelbridge/core';

export const CSV_HEADER = [
  'day',
  'provider',
  'model',
  'client',
  'requests',
  'input_tokens',
  'output_tokens',
  'cached_input_tokens',
  'images',
  'requests_without_usage',
] as const;

/** Quotes a cell and neutralises spreadsheet formula injection. */
export function csvCell(value: string | number): string {
  let s = String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n']/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** UTF-8 with BOM so Excel opens Vietnamese text correctly; CRLF line endings. */
export function buildUsageCsv(rows: UsageDailyRow[], clientNames: Record<string, string>): string {
  const lines = [CSV_HEADER.join(',')];
  for (const r of rows) {
    lines.push(
      [
        r.day,
        r.providerId,
        r.modelId,
        clientNames[r.clientId] ?? r.clientId,
        r.requestCount,
        r.inputTokens,
        r.outputTokens,
        r.cachedInputTokens,
        r.imageCount,
        r.unknownUsageCount,
      ]
        .map(csvCell)
        .join(','),
    );
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}
