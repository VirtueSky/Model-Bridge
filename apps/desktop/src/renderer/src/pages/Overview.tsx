import { Play, RotateCw, Square } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Nav } from '@/App';
import {
  CopyButton,
  EmptyState,
  ErrorState,
  PageHeader,
  QueryView,
  ServerStateBadge,
} from '@/components/common';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { fmtDateTime, fmtDuration, fmtInt } from '@/lib/format';
import { useIpcMutation, useIpcQuery, usePageVisible, useServerStatus } from '@/lib/hooks';

export function ServerControls() {
  const { t } = useTranslation();
  const status = useServerStatus();
  const start = useIpcMutation('server:start', ['server:status']);
  const stop = useIpcMutation('server:stop', ['server:status']);
  const restart = useIpcMutation('server:restart', ['server:status']);
  const busy =
    status?.state === 'starting' ||
    status?.state === 'stopping' ||
    start.isPending ||
    stop.isPending ||
    restart.isPending;
  if (!status) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {status.state === 'running' ? (
        <>
          <Button variant="outline" disabled={busy} onClick={() => stop.mutate(undefined)}>
            <Square /> {t('server.stop')}
          </Button>
          <Button variant="outline" disabled={busy} onClick={() => restart.mutate(undefined)}>
            <RotateCw /> {t('server.restart')}
          </Button>
        </>
      ) : (
        <Button disabled={busy} onClick={() => start.mutate(undefined)} data-testid="server-start">
          <Play /> {t('server.start')}
        </Button>
      )}
    </div>
  );
}

function Uptime({ startedAt }: { startedAt: string | null }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  return <>{startedAt ? fmtDuration(now - new Date(startedAt).getTime()) : '—'}</>;
}

export function OverviewPage({ nav }: { nav: Nav }) {
  const { t } = useTranslation();
  const status = useServerStatus();
  const visible = usePageVisible();
  const overview = useIpcQuery('overview:get', undefined, { refetchInterval: visible ? 3000 : false });

  return (
    <>
      <PageHeader
        title={t('overview.title')}
        description={t('overview.description')}
        actions={<ServerControls />}
      />
      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>{t('overview.server')}</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3 text-sm sm:grid-cols-2">
            <div>
              <p className="text-muted-foreground">{t('overview.status')}</p>
              <div className="mt-1">
                <ServerStateBadge status={status} />
              </div>
            </div>
            <div>
              <p className="text-muted-foreground">{t('overview.uptime')}</p>
              <p className="mt-1 font-medium">
                {status?.state === 'running' ? <Uptime startedAt={status.startedAt} /> : '—'}
              </p>
            </div>
            <div className="sm:col-span-2">
              <p className="text-muted-foreground">{t('overview.endpoint')}</p>
              <div className="mt-1 flex items-center gap-2">
                <code className="rounded bg-muted px-2 py-1 font-mono text-xs" data-testid="endpoint">
                  {status?.endpoint ?? '—'}
                </code>
                {status?.endpoint && <CopyButton text={status.endpoint} />}
              </div>
            </div>
            {status?.error && (
              <Alert variant="destructive" className="sm:col-span-2">
                <p className="font-medium">
                  {t(`server.errors.${status.error.code}`, { defaultValue: status.error.code })}
                </p>
                <p className="mt-1">{status.error.message}</p>
                <Button
                  size="sm"
                  variant="outline"
                  className="mt-2"
                  onClick={() => void window.modelbridge.invoke('app:openLogs')}
                >
                  {t('server.openLogs')}
                </Button>
              </Alert>
            )}
          </CardContent>
        </Card>

        <QueryView query={overview}>
          {(o) => (
            <Card>
              <CardHeader>
                <CardTitle>{t('overview.today')}</CardTitle>
              </CardHeader>
              <CardContent className="grid grid-cols-2 gap-3 text-sm">
                <Stat
                  label={t('overview.requests')}
                  value={fmtInt(o.today.requests)}
                  testId="today-requests"
                />
                <Stat label={t('overview.images')} value={fmtInt(o.today.images)} />
                <Stat
                  label={t('usage.inputTokens')}
                  value={fmtInt(o.today.inputTokens)}
                  testId="today-input"
                />
                <Stat label={t('usage.outputTokens')} value={fmtInt(o.today.outputTokens)} />
                {o.today.unknownUsage > 0 && (
                  <p className="col-span-2 text-xs text-muted-foreground">
                    {t('usage.unknownCount', { count: o.today.unknownUsage })}
                  </p>
                )}
              </CardContent>
            </Card>
          )}
        </QueryView>
      </div>

      <QueryView query={overview}>
        {(o) => (
          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            {o.providersConfigured === 0 && (
              <Alert variant="warning" className="lg:col-span-2">
                {t('overview.noProvider')}{' '}
                <Button size="sm" variant="link" onClick={() => nav.go('providers')}>
                  {t('nav.providers')}
                </Button>
              </Alert>
            )}
            <Card>
              <CardHeader>
                <CardTitle>{t('overview.recentErrors')}</CardTitle>
              </CardHeader>
              <CardContent>
                {o.recentErrors.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{t('overview.noErrors')}</p>
                ) : (
                  <ul className="divide-y text-sm" data-testid="recent-errors">
                    {o.recentErrors.map((e) => (
                      <li key={e.id} className="flex flex-wrap justify-between gap-2 py-2">
                        <span>
                          <code className="font-mono text-destructive">{e.errorCode}</code> · {e.tool}
                          {e.clientName ? ` · ${e.clientName}` : ''}
                        </span>
                        <span className="text-muted-foreground">{fmtDateTime(e.at)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>{t('overview.recentClients')}</CardTitle>
              </CardHeader>
              <CardContent>
                {o.recentClients.length === 0 ? (
                  <EmptyState title={t('overview.noClients')}>
                    <Button size="sm" onClick={() => nav.go('connections')}>
                      {t('overview.connectClient')}
                    </Button>
                  </EmptyState>
                ) : (
                  <ul className="divide-y text-sm">
                    {o.recentClients.map((c) => (
                      <li key={c.id} className="flex justify-between py-2">
                        <span className="font-medium">{c.name}</span>
                        <span className="text-muted-foreground">{fmtDateTime(c.lastSeenAt)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
          </div>
        )}
      </QueryView>
      {overview.error && !overview.data ? <ErrorState error={overview.error} /> : null}
    </>
  );
}

function Stat({ label, value, testId }: { label: string; value: string; testId?: string }) {
  return (
    <div>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-0.5 text-lg font-semibold tabular-nums" data-testid={testId}>
        {value}
      </p>
    </div>
  );
}
