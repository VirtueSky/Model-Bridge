import { Fragment, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EmptyState, PageHeader, QueryView } from '@/components/common';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Label, Select } from '@/components/ui/input';
import { TBody, TD, TH, THead, TR, Table } from '@/components/ui/table';
import { fmtDateTime, fmtDuration, fmtInt } from '@/lib/format';
import { useIpcQuery, usePageVisible } from '@/lib/hooks';
import { PROVIDER_NAMES } from '@/pages/Providers';
import { PROVIDER_IDS, type ProviderId } from '@shared/domain';
import type { RequestView } from '@shared/ipc';

const STATES = ['completed', 'failed', 'cancelled', 'timed_out', 'running'] as const;
const RANGES = { '1d': 1, '7d': 7, '30d': 30, all: null } as const;

function StateBadge({ state }: { state: RequestView['state'] }) {
  const { t } = useTranslation();
  const v =
    state === 'completed'
      ? 'success'
      : state === 'failed' || state === 'timed_out'
        ? 'destructive'
        : 'secondary';
  return <Badge variant={v}>{t(`history.state.${state}`)}</Badge>;
}

export function HistoryPage() {
  const { t } = useTranslation();
  const [state, setState] = useState<(typeof STATES)[number] | ''>('');
  const [clientId, setClientId] = useState('');
  const [providerId, setProviderId] = useState<ProviderId | ''>('');
  const [range, setRange] = useState<keyof typeof RANGES>('7d');
  const [open, setOpen] = useState<string | null>(null);
  const visible = usePageVisible();
  const clients = useIpcQuery('clients:list');
  // Recomputed only when the range changes so the query key stays stable between polls.
  const from = useMemo(() => {
    const days = RANGES[range];
    return days === null ? undefined : new Date(Date.now() - days * 86_400_000).toISOString();
  }, [range]);
  const history = useIpcQuery(
    'history:list',
    {
      ...(state ? { state } : {}),
      ...(clientId ? { clientId } : {}),
      ...(providerId ? { providerId } : {}),
      ...(from ? { from } : {}),
      limit: 500,
    },
    { refetchInterval: visible ? 5000 : false },
  );

  return (
    <>
      <PageHeader title={t('history.title')} description={t('history.description')} />
      <div className="mb-4 flex flex-wrap items-end gap-3" role="group" aria-label={t('history.filters')}>
        <div className="flex flex-col gap-1">
          <Label htmlFor="f-state">{t('history.stateLabel')}</Label>
          <Select
            id="f-state"
            data-testid="filter-state"
            value={state}
            onChange={(e) => setState(e.target.value as typeof state)}
          >
            <option value="">{t('common.all')}</option>
            {STATES.map((s) => (
              <option key={s} value={s}>
                {t(`history.state.${s}`)}
              </option>
            ))}
          </Select>
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="f-client">{t('history.client')}</Label>
          <Select id="f-client" value={clientId} onChange={(e) => setClientId(e.target.value)}>
            <option value="">{t('common.all')}</option>
            {clients.data?.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="f-provider">{t('history.provider')}</Label>
          <Select
            id="f-provider"
            value={providerId}
            onChange={(e) => setProviderId(e.target.value as ProviderId | '')}
          >
            <option value="">{t('common.all')}</option>
            {PROVIDER_IDS.map((p) => (
              <option key={p} value={p}>
                {PROVIDER_NAMES[p]}
              </option>
            ))}
          </Select>
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="f-range">{t('history.range')}</Label>
          <Select
            id="f-range"
            data-testid="filter-range"
            value={range}
            onChange={(e) => setRange(e.target.value as keyof typeof RANGES)}
          >
            {Object.keys(RANGES).map((r) => (
              <option key={r} value={r}>
                {t(`history.ranges.${r}`)}
              </option>
            ))}
          </Select>
        </div>
      </div>
      <QueryView
        query={history}
        isEmpty={(d) => d.requests.length === 0}
        empty={<EmptyState title={t('history.empty')} />}
      >
        {(d) => (
          <Card>
            <CardContent className="pt-4">
              {!d.contentStored && (
                <p className="mb-2 text-xs text-muted-foreground">{t('history.contentHidden')}</p>
              )}
              <Table>
                <THead>
                  <TR>
                    <TH>{t('history.time')}</TH>
                    <TH>{t('history.client')}</TH>
                    <TH>{t('history.tool')}</TH>
                    <TH>{t('history.model')}</TH>
                    <TH>{t('history.stateLabel')}</TH>
                    <TH className="text-right">{t('history.duration')}</TH>
                    <TH className="text-right">{t('history.tokens')}</TH>
                    <TH>{t('history.error')}</TH>
                  </TR>
                </THead>
                <TBody>
                  {d.requests.map((r) => (
                    <Fragment key={r.id}>
                      <TR data-testid="history-row" data-state={r.state}>
                        <TD className="whitespace-nowrap text-xs">{fmtDateTime(r.startedAt)}</TD>
                        <TD>{r.clientName ?? r.clientId}</TD>
                        <TD className="font-mono text-xs">{r.tool}</TD>
                        <TD className="text-xs">
                          {r.providerId ? `${PROVIDER_NAMES[r.providerId]} · ${r.modelId}` : '—'}
                        </TD>
                        <TD>
                          <StateBadge state={r.state} />
                        </TD>
                        <TD className="text-right text-xs tabular-nums">{fmtDuration(r.durationMs)}</TD>
                        <TD className="text-right text-xs tabular-nums">
                          {r.state === 'completed'
                            ? `${fmtInt(r.inputTokens)} / ${fmtInt(r.outputTokens)}`
                            : '—'}
                          {r.imageCount ? ` · ${r.imageCount} 🖼` : ''}
                        </TD>
                        <TD className="font-mono text-xs text-destructive">
                          {r.errorCode ?? ''}
                          {r.content && (
                            <Button
                              size="sm"
                              variant="link"
                              onClick={() => setOpen(open === r.id ? null : r.id)}
                              aria-expanded={open === r.id}
                            >
                              {t('history.content')}
                            </Button>
                          )}
                        </TD>
                      </TR>
                      {open === r.id && r.content && (
                        <TR>
                          <TD colSpan={8}>
                            <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded bg-muted p-2 text-xs">
                              {r.content.input}
                            </pre>
                            {r.content.output && (
                              <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap rounded bg-muted p-2 text-xs">
                                {r.content.output}
                              </pre>
                            )}
                          </TD>
                        </TR>
                      )}
                    </Fragment>
                  ))}
                </TBody>
              </Table>
            </CardContent>
          </Card>
        )}
      </QueryView>
    </>
  );
}
