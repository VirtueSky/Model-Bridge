import { Download, Table2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ExternalLink, PageHeader, QueryView, useConfirm, useErrorMessage } from '@/components/common';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { FieldError, Input, Label, Select } from '@/components/ui/input';
import { TBody, TD, TH, THead, TR, Table } from '@/components/ui/table';
import { addDays, fmtDay, fmtInt, fmtUsd, localDay } from '@/lib/format';
import { useIpcMutation, useIpcQuery, usePageVisible } from '@/lib/hooks';
import { PROVIDER_NAMES } from '@/pages/Providers';
import { PROVIDER_LINKS, isCliProvider, type ProviderId } from '@shared/domain';
import type { UsageQuery, UsageSummaryView } from '@shared/ipc';

type Preset = 'today' | '7d' | '30d' | 'month' | 'custom';

export function rangeFor(preset: Preset, custom: { from: string; to: string }): { from: string; to: string } {
  const today = localDay();
  switch (preset) {
    case 'today':
      return { from: today, to: today };
    case '7d':
      return { from: addDays(today, -6), to: today };
    case '30d':
      return { from: addDays(today, -29), to: today };
    case 'month':
      return { from: `${today.slice(0, 8)}01`, to: today };
    default:
      return custom.from <= custom.to ? custom : { from: custom.to, to: custom.from };
  }
}

/** Token cells say "Unknown" (never 0) when every request in the row lacked usage data. */
function Tokens({ value, requests, unknown }: { value: number; requests: number; unknown: number }) {
  const { t } = useTranslation();
  if (requests > 0 && unknown === requests)
    return <span className="text-muted-foreground">{t('common.unknown')}</span>;
  return <>{fmtInt(value)}</>;
}

function Totals({ s }: { s: UsageSummaryView }) {
  const { t } = useTranslation();
  const tile = (label: string, value: React.ReactNode, testId?: string) => (
    <Card>
      <CardContent className="pt-4">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className="mt-1 text-2xl font-semibold tabular-nums" data-testid={testId}>
          {value}
        </p>
      </CardContent>
    </Card>
  );
  const all = s.totals;
  return (
    <div className="grid gap-3 sm:grid-cols-3 xl:grid-cols-6">
      {tile(
        t('usage.inputTokens'),
        <Tokens value={all.inputTokens} requests={all.requests} unknown={all.unknownUsage} />,
        'total-input',
      )}
      {tile(
        t('usage.outputTokens'),
        <Tokens value={all.outputTokens} requests={all.requests} unknown={all.unknownUsage} />,
        'total-output',
      )}
      {tile(
        t('usage.cachedTokens'),
        <Tokens value={all.cachedInputTokens} requests={all.requests} unknown={all.unknownUsage} />,
      )}
      {tile(t('usage.images'), fmtInt(all.images))}
      {tile(t('usage.requests'), fmtInt(all.requests), 'total-requests')}
      {tile(
        t('usage.estimate'),
        all.cost ? (
          <span data-testid="total-cost">
            {fmtUsd(all.cost.micros)} <span className="text-sm font-normal">USD</span>
          </span>
        ) : (
          <span className="text-sm font-normal text-muted-foreground">{t('usage.noPrices')}</span>
        ),
      )}
    </div>
  );
}

function DailyChart({ s }: { s: UsageSummaryView }) {
  const { t } = useTranslation();
  const [table, setTable] = useState(false);
  const data = s.daily.map((d) => ({
    day: fmtDay(d.day),
    input: d.inputTokens,
    output: d.outputTokens,
    requests: d.requests,
    unknown: d.unknownUsage,
  }));
  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between">
        <div>
          <CardTitle>{t('usage.chartTitle')}</CardTitle>
          <CardDescription>{t('usage.chartHelp')}</CardDescription>
        </div>
        <Button size="sm" variant="outline" aria-pressed={table} onClick={() => setTable(!table)}>
          <Table2 /> {table ? t('usage.showChart') : t('usage.showTable')}
        </Button>
      </CardHeader>
      <CardContent>
        {table ? (
          <Table>
            <THead>
              <TR>
                <TH>{t('usage.day')}</TH>
                <TH className="text-right">{t('usage.inputTokens')}</TH>
                <TH className="text-right">{t('usage.outputTokens')}</TH>
                <TH className="text-right">{t('usage.requests')}</TH>
              </TR>
            </THead>
            <TBody>
              {s.daily.map((d) => (
                <TR key={d.day}>
                  <TD>{d.day}</TD>
                  <TD className="text-right tabular-nums">
                    <Tokens value={d.inputTokens} requests={d.requests} unknown={d.unknownUsage} />
                  </TD>
                  <TD className="text-right tabular-nums">
                    <Tokens value={d.outputTokens} requests={d.requests} unknown={d.unknownUsage} />
                  </TD>
                  <TD className="text-right tabular-nums">{fmtInt(d.requests)}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        ) : (
          <div className="h-72" role="img" aria-label={t('usage.chartTitle')}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 8 }} barCategoryGap="20%">
                <CartesianGrid vertical={false} stroke="var(--border)" />
                <XAxis
                  dataKey="day"
                  tickLine={false}
                  axisLine={{ stroke: 'var(--border)' }}
                  tick={{ fill: 'var(--muted-foreground)', fontSize: 11 }}
                  minTickGap={12}
                />
                <YAxis
                  tickLine={false}
                  axisLine={false}
                  width={56}
                  tick={{ fill: 'var(--muted-foreground)', fontSize: 11 }}
                  tickFormatter={(v: number) =>
                    new Intl.NumberFormat(undefined, { notation: 'compact' }).format(v)
                  }
                />
                <Tooltip
                  cursor={{ fill: 'var(--muted)', opacity: 0.6 }}
                  contentStyle={{
                    background: 'var(--surface)',
                    border: '1px solid var(--border)',
                    borderRadius: 8,
                    color: 'var(--card-foreground)',
                    fontSize: 12,
                  }}
                  labelStyle={{ color: 'var(--card-foreground)', fontWeight: 600 }}
                  formatter={(value, name) => [
                    fmtInt(typeof value === 'number' ? value : Number(value)),
                    String(name),
                  ]}
                />
                <Legend
                  wrapperStyle={{ fontSize: 12 }}
                  formatter={(value) => <span style={{ color: 'var(--foreground)' }}>{String(value)}</span>}
                />
                {/* 2px surface stroke = the gap between stacked segments; rounded data-end on the top segment only. */}
                <Bar
                  dataKey="input"
                  name={t('usage.inputTokens')}
                  stackId="t"
                  fill="var(--chart-input)"
                  stroke="var(--surface)"
                  strokeWidth={2}
                />
                <Bar
                  dataKey="output"
                  name={t('usage.outputTokens')}
                  stackId="t"
                  fill="var(--chart-output)"
                  stroke="var(--surface)"
                  strokeWidth={2}
                  radius={[4, 4, 0, 0]}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/** Subscription (CLI accounts, never priced) vs API usage. */
function SourceSplit({ s }: { s: UsageSummaryView }) {
  const { t } = useTranslation();
  const { subscription: sub, api } = s.bySource;
  if (sub.requests === 0) return null;
  const tokens = (x: UsageSummaryView['bySource']['api']) => fmtInt(x.inputTokens + x.outputTokens);
  return (
    <div className="grid gap-3 sm:grid-cols-2" data-testid="usage-by-source">
      <Card data-testid="usage-source-subscription">
        <CardContent className="pt-4">
          <p className="flex items-center gap-2 text-xs text-muted-foreground">
            <Badge variant="secondary">{t('usage.source.subscription')}</Badge> {t('usage.subscriptionHelp')}
          </p>
          <p className="mt-2 text-sm">
            <span className="text-lg font-semibold tabular-nums" data-testid="source-subscription-requests">
              {fmtInt(sub.requests)}
            </span>{' '}
            {t('usage.requests').toLowerCase()} ·{' '}
            <span className="font-semibold tabular-nums" data-testid="source-subscription-tokens">
              {tokens(sub)}
            </span>{' '}
            tokens
          </p>
        </CardContent>
      </Card>
      <Card data-testid="usage-source-api">
        <CardContent className="pt-4">
          <p className="flex items-center gap-2 text-xs text-muted-foreground">
            <Badge variant="outline">{t('usage.source.api')}</Badge> {t('usage.apiHelp')}
          </p>
          <p className="mt-2 text-sm">
            <span className="text-lg font-semibold tabular-nums">{fmtInt(api.requests)}</span>{' '}
            {t('usage.requests').toLowerCase()} · <span className="font-semibold tabular-nums">{tokens(api)}</span> tokens
          </p>
        </CardContent>
      </Card>
    </div>
  );
}

function GroupTable({ s, groupBy }: { s: UsageSummaryView; groupBy: UsageQuery['groupBy'] }) {
  const { t } = useTranslation();
  if (groupBy === 'none') return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('usage.byGroup', { group: t(`usage.group.${groupBy}`) })}</CardTitle>
      </CardHeader>
      <CardContent>
        <Table data-testid="usage-groups">
          <THead>
            <TR>
              <TH>{t(`usage.group.${groupBy}`)}</TH>
              <TH className="text-right">{t('usage.inputTokens')}</TH>
              <TH className="text-right">{t('usage.outputTokens')}</TH>
              <TH className="text-right">{t('usage.images')}</TH>
              <TH className="text-right">{t('usage.requests')}</TH>
              <TH className="text-right">{t('usage.unknownCol')}</TH>
              {s.hasPrices && <TH className="text-right">{t('usage.estimateUsd')}</TH>}
            </TR>
          </THead>
          <TBody>
            {s.groups.map((g) => (
              <TR key={g.key}>
                <TD className="font-medium">
                  {g.label}{' '}
                  {g.source === 'subscription' && <Badge variant="secondary">{t('usage.source.subscription')}</Badge>}
                </TD>
                <TD className="text-right tabular-nums">
                  <Tokens value={g.inputTokens} requests={g.requests} unknown={g.unknownUsage} />
                </TD>
                <TD className="text-right tabular-nums">
                  <Tokens value={g.outputTokens} requests={g.requests} unknown={g.unknownUsage} />
                </TD>
                <TD className="text-right tabular-nums">{fmtInt(g.images)}</TD>
                <TD className="text-right tabular-nums">{fmtInt(g.requests)}</TD>
                <TD className="text-right tabular-nums">{fmtInt(g.unknownUsage)}</TD>
                {s.hasPrices && (
                  <TD className="text-right tabular-nums">
                    {g.source === 'subscription' ? (
                      <span className="text-muted-foreground">{t('usage.source.subscription')}</span>
                    ) : g.costMicros === null ? (
                      '—'
                    ) : (
                      fmtUsd(g.costMicros)
                    )}
                  </TD>
                )}
              </TR>
            ))}
          </TBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function PricesCard({ s }: { s: UsageSummaryView }) {
  const { t } = useTranslation();
  const prices = useIpcQuery('usage:prices:list');
  const models = useIpcQuery('models:list');
  const set = useIpcMutation('usage:prices:set', ['usage:prices:list', 'usage:summary']);
  const remove = useIpcMutation('usage:prices:remove', ['usage:prices:list', 'usage:summary']);
  const message = useErrorMessage();
  const [confirm, dialog] = useConfirm();
  const [form, setForm] = useState({ model: '', input: '', output: '', cached: '', image: '' });
  const choices = useMemo(() => {
    const m = new Map<string, { providerId: string; modelId: string }>();
    for (const x of s.options.models) m.set(`${x.providerId}/${x.modelId}`, x);
    for (const x of models.data?.models ?? []) m.set(`${x.providerId}/${x.modelId}`, x);
    // Subscription usage is never priced (spec: Optional estimated cost).
    return [...m.values()].filter((x) => !isCliProvider(x.providerId));
  }, [s.options.models, models.data]);
  const num = (v: string) => (v.trim() === '' ? null : Number(v.replace(',', '.')));
  const usd = (micros: number | null) => (micros === null ? '—' : fmtUsd(micros));

  return (
    <Card>
      {dialog}
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          {t('usage.pricesTitle')} <Badge variant="warning">{t('usage.estimateLabel')}</Badge>
        </CardTitle>
        <CardDescription>{t('usage.pricesHelp')}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <form
          className="grid items-end gap-2 md:grid-cols-6"
          onSubmit={(e) => {
            e.preventDefault();
            const [providerId, ...rest] = form.model.split('/');
            set.mutate(
              {
                providerId: providerId as ProviderId,
                modelId: rest.join('/'),
                inputPerMtok: num(form.input) ?? 0,
                outputPerMtok: num(form.output) ?? 0,
                cachedInputPerMtok: num(form.cached),
                perImage: num(form.image),
              },
              { onSuccess: () => setForm({ model: '', input: '', output: '', cached: '', image: '' }) },
            );
          }}
        >
          <div className="flex flex-col gap-1 md:col-span-2">
            <Label htmlFor="price-model">{t('usage.priceModel')}</Label>
            <Select
              id="price-model"
              value={form.model}
              onChange={(e) => setForm({ ...form, model: e.target.value })}
            >
              <option value="">—</option>
              {choices.map((c) => (
                <option key={`${c.providerId}/${c.modelId}`} value={`${c.providerId}/${c.modelId}`}>
                  {c.providerId}/{c.modelId}
                </option>
              ))}
            </Select>
          </div>
          {(['input', 'output', 'cached', 'image'] as const).map((k) => (
            <div key={k} className="flex flex-col gap-1">
              <Label htmlFor={`price-${k}`}>{t(`usage.price.${k}`)}</Label>
              <Input
                id={`price-${k}`}
                inputMode="decimal"
                placeholder={k === 'cached' || k === 'image' ? t('usage.optional') : '0.00'}
                value={form[k]}
                onChange={(e) => setForm({ ...form, [k]: e.target.value })}
              />
            </div>
          ))}
          <Button type="submit" className="md:col-span-6 md:w-fit" disabled={!form.model || set.isPending}>
            {t('usage.savePrice')}
          </Button>
        </form>
        {set.error && <FieldError>{message(set.error)}</FieldError>}
        <QueryView
          query={prices}
          isEmpty={(d) => d.length === 0}
          empty={<p className="text-sm text-muted-foreground">{t('usage.noPricesYet')}</p>}
        >
          {(list) => (
            <Table>
              <THead>
                <TR>
                  <TH>{t('usage.priceModel')}</TH>
                  <TH className="text-right">{t('usage.price.input')}</TH>
                  <TH className="text-right">{t('usage.price.output')}</TH>
                  <TH className="text-right">{t('usage.price.cached')}</TH>
                  <TH className="text-right">{t('usage.price.image')}</TH>
                  <TH />
                </TR>
              </THead>
              <TBody>
                {list.map((p) => (
                  <TR key={`${p.providerId}/${p.modelId}`}>
                    <TD className="font-mono text-xs">
                      {p.providerId}/{p.modelId}
                    </TD>
                    <TD className="text-right tabular-nums">{usd(p.inputPerMtokMicros)}</TD>
                    <TD className="text-right tabular-nums">{usd(p.outputPerMtokMicros)}</TD>
                    <TD className="text-right tabular-nums">{usd(p.cachedInputPerMtokMicros)}</TD>
                    <TD className="text-right tabular-nums">{usd(p.perImageMicros)}</TD>
                    <TD className="text-right">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={async () => {
                          if (
                            await confirm({
                              title: t('usage.removePrice'),
                              description: `${p.providerId}/${p.modelId}`,
                              confirmLabel: t('common.delete'),
                              destructive: true,
                            })
                          )
                            remove.mutate({ providerId: p.providerId, modelId: p.modelId });
                        }}
                      >
                        {t('common.delete')}
                      </Button>
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          )}
        </QueryView>
      </CardContent>
    </Card>
  );
}

export function UsagePage() {
  const { t } = useTranslation();
  const [preset, setPreset] = useState<Preset>('7d');
  const [custom, setCustom] = useState({ from: addDays(localDay(), -6), to: localDay() });
  const [groupBy, setGroupBy] = useState<UsageQuery['groupBy']>('client');
  const [providerId, setProviderId] = useState<ProviderId | ''>('');
  const [model, setModel] = useState('');
  const [clientId, setClientId] = useState('');
  const visible = usePageVisible();
  const range = rangeFor(preset, custom);
  const query: UsageQuery = {
    ...range,
    groupBy,
    ...(providerId ? { providerId } : {}),
    ...(model
      ? { providerId: model.split('/')[0] as ProviderId, modelId: model.split('/').slice(1).join('/') }
      : {}),
    ...(clientId ? { clientId } : {}),
  };
  // Live refresh every 3 s while this screen is visible (design D6).
  const summary = useIpcQuery('usage:summary', query, {
    refetchInterval: visible ? 3000 : false,
    placeholderData: (prev) => prev,
  });
  const providers = useIpcQuery('providers:list');
  const exportCsv = useIpcMutation('usage:exportCsv');
  const message = useErrorMessage();

  return (
    <>
      <PageHeader
        title={t('usage.title')}
        description={t('usage.description')}
        actions={
          <Button variant="outline" disabled={exportCsv.isPending} onClick={() => exportCsv.mutate(query)}>
            <Download /> {t('usage.exportCsv')}
          </Button>
        }
      />
      {exportCsv.data?.saved && (
        <p className="mb-2 text-sm text-success">{t('usage.exported', { rows: exportCsv.data.rows })}</p>
      )}
      {exportCsv.error && <FieldError>{message(exportCsv.error)}</FieldError>}

      <div className="mb-4 flex flex-wrap items-end gap-3" role="group" aria-label={t('usage.filters')}>
        <div className="flex flex-col gap-1">
          <Label htmlFor="u-range">{t('usage.range')}</Label>
          <Select
            id="u-range"
            data-testid="usage-range"
            value={preset}
            onChange={(e) => setPreset(e.target.value as Preset)}
          >
            {(['today', '7d', '30d', 'month', 'custom'] as const).map((p) => (
              <option key={p} value={p}>
                {t(`usage.ranges.${p}`)}
              </option>
            ))}
          </Select>
        </div>
        {preset === 'custom' && (
          <>
            <div className="flex flex-col gap-1">
              <Label htmlFor="u-from">{t('usage.from')}</Label>
              <Input
                id="u-from"
                type="date"
                value={custom.from}
                onChange={(e) => e.target.value && setCustom({ ...custom, from: e.target.value })}
              />
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="u-to">{t('usage.to')}</Label>
              <Input
                id="u-to"
                type="date"
                value={custom.to}
                onChange={(e) => e.target.value && setCustom({ ...custom, to: e.target.value })}
              />
            </div>
          </>
        )}
        <div className="flex flex-col gap-1">
          <Label htmlFor="u-provider">{t('history.provider')}</Label>
          <Select
            id="u-provider"
            value={providerId}
            onChange={(e) => setProviderId(e.target.value as ProviderId | '')}
          >
            <option value="">{t('common.all')}</option>
            {summary.data?.options.providers.map((p) => (
              <option key={p} value={p}>
                {PROVIDER_NAMES[p]}
              </option>
            ))}
          </Select>
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="u-model">{t('usage.group.model')}</Label>
          <Select
            id="u-model"
            data-testid="usage-model"
            value={model}
            onChange={(e) => setModel(e.target.value)}
          >
            <option value="">{t('common.all')}</option>
            {summary.data?.options.models.map((m) => (
              <option key={`${m.providerId}/${m.modelId}`} value={`${m.providerId}/${m.modelId}`}>
                {m.providerId}/{m.modelId}
              </option>
            ))}
          </Select>
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="u-client">{t('usage.group.client')}</Label>
          <Select id="u-client" value={clientId} onChange={(e) => setClientId(e.target.value)}>
            <option value="">{t('common.all')}</option>
            {summary.data?.options.clients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="u-group">{t('usage.groupBy')}</Label>
          <Select
            id="u-group"
            data-testid="usage-group"
            value={groupBy}
            onChange={(e) => setGroupBy(e.target.value as UsageQuery['groupBy'])}
          >
            {(['none', 'provider', 'model', 'client'] as const).map((g) => (
              <option key={g} value={g}>
                {t(`usage.group.${g}`)}
              </option>
            ))}
          </Select>
        </div>
      </div>

      <QueryView query={summary}>
        {(s) => (
          <div className="flex flex-col gap-4">
            <Totals s={s} />
            <SourceSplit s={s} />
            {s.totals.unknownUsage > 0 && (
              <Alert variant="info" data-testid="unknown-usage">
                {t('usage.unknownCount', { count: s.totals.unknownUsage })}
              </Alert>
            )}
            {s.totals.cost ? (
              <Alert variant="warning">
                <p className="font-medium" data-testid="estimate-line">
                  {t('usage.estimateLine', { amount: fmtUsd(s.totals.cost.micros) })}
                </p>
                <p className="mt-1 text-sm">{t('usage.estimateNote')}</p>
                {s.totals.cost.excludedUnknown > 0 && (
                  <p className="mt-1 text-sm">
                    {t('usage.excludedUnknown', { count: s.totals.cost.excludedUnknown })}
                  </p>
                )}
                {s.totals.cost.unpricedRequests > 0 && (
                  <p className="mt-1 text-sm">
                    {t('usage.unpriced', { count: s.totals.cost.unpricedRequests })}
                  </p>
                )}
              </Alert>
            ) : (
              <p className="text-sm text-muted-foreground">{t('usage.noPricesHint')}</p>
            )}
            <DailyChart s={s} />
            <GroupTable s={s} groupBy={groupBy} />
            <Card>
              <CardHeader>
                <CardTitle>{t('usage.billingTitle')}</CardTitle>
                <CardDescription>{t('usage.billingHelp')}</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-wrap gap-4">
                {(providers.data ?? [])
                  .filter((p) => p.hasKey)
                  .map((p) => (
                    <ExternalLink key={p.id} href={PROVIDER_LINKS[p.id].billingUrl}>
                      {t('usage.viewOn', { provider: PROVIDER_NAMES[p.id] })}
                    </ExternalLink>
                  ))}
                {!(providers.data ?? []).some((p) => p.hasKey) && (
                  <span className="text-sm text-muted-foreground">{t('usage.noProviders')}</span>
                )}
              </CardContent>
            </Card>
            <PricesCard s={s} />
          </div>
        )}
      </QueryView>
    </>
  );
}
