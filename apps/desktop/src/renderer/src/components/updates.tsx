// Update banner and Settings card (docs/electron-github-release-update.md §9).
// Checks, downloads and installs all run in main; this only renders its state.
import { useQueryClient } from '@tanstack/react-query';
import { Download, ExternalLink, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { fmtBytes, fmtDateTime } from '@/lib/format';
import { useIpcMutation, useIpcQuery } from '@/lib/hooks';
import { call } from '@/lib/ipc';
import type { UpdateStateView } from '@shared/ipc';

/** Live update state: initial fetch + push events from main. */
export function useUpdateState(): UpdateStateView | undefined {
  const qc = useQueryClient();
  const q = useIpcQuery('update:get');
  useEffect(
    () => window.modelbridge.on('update:state', (st) => qc.setQueryData(['update:get', null], st)),
    [qc],
  );
  return q.data;
}

const hasUpdate = (s: UpdateStateView | undefined): s is UpdateStateView =>
  Boolean(s && ['available', 'downloading', 'downloaded'].includes(s.status) && s.latest);

function UpdateNotice({ state }: { state: UpdateStateView }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [notes, setNotes] = useState(false);
  const [dmgOpened, setDmgOpened] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const size = state.size ? ` (${fmtBytes(state.size)})` : '';
  const kind = state.supported ? state.installKind : 'page';
  const label =
    kind === 'page'
      ? t('update.openPage')
      : kind === 'installer'
        ? state.status === 'downloaded'
          ? t('update.install')
          : `${t('update.downloadInstall')}${size}`
        : state.status === 'downloaded'
          ? t('update.openDmg')
          : `${t('update.download')}${size}`;

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      if (kind === 'page') {
        await call('shell:openExternal', { url: state.pageUrl });
        return;
      }
      if (state.status !== 'downloaded') await call('update:download');
      const r = await call('update:install');
      if (r.action === 'dmg') setDmgOpened(true);
    } catch {
      setError(t('update.failed'));
    } finally {
      setBusy(false);
    }
  };

  const progress =
    state.progress && state.progress.total > 0 ? state.progress.received / state.progress.total : null;
  const errorText = state.errorCode
    ? t(`update.errors.${state.errorCode}`, { defaultValue: state.error ?? '' })
    : error;

  return (
    <Alert variant="info" data-testid="update-notice">
      <div className="flex flex-col gap-2">
        <p className="font-medium">
          {t('update.available', { latest: state.latest, current: state.current })}
          {state.publishedAt && (
            <span className="ml-2 font-normal text-muted-foreground">{fmtDateTime(state.publishedAt)}</span>
          )}
        </p>
        {state.notes && (
          <div>
            <button type="button" className="text-xs underline" onClick={() => setNotes(!notes)}>
              {notes ? t('update.hideNotes') : t('update.showNotes')}
            </button>
            {notes && (
              <pre className="mt-1 max-h-60 overflow-y-auto whitespace-pre-wrap rounded border bg-card p-2 font-sans text-xs">
                {state.notes}
              </pre>
            )}
          </div>
        )}
        {state.status === 'downloading' && (
          <div
            role="progressbar"
            aria-label={t('update.downloading')}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress === null ? undefined : Math.round(progress * 100)}
            className="h-1.5 w-full max-w-sm overflow-hidden rounded bg-muted"
          >
            <div
              className="h-full bg-primary transition-all"
              style={{ width: `${Math.round((progress ?? 0) * 100)}%` }}
            />
          </div>
        )}
        {dmgOpened && <p className="text-xs">{t('update.dmgHelp')}</p>}
        {errorText && state.status !== 'downloading' && (
          <p className="text-xs text-destructive">{errorText}</p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={busy || state.status === 'downloading'} onClick={() => void run()}>
            {kind === 'page' ? <ExternalLink /> : <Download />}
            {state.status === 'downloading' ? t('update.downloading') : label}
          </Button>
          {!state.skipped && (
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void call('update:skip')}>
              {t('update.skip')}
            </Button>
          )}
        </div>
      </div>
    </Alert>
  );
}

/** Global banner: hidden when the user skipped this version (automatic checks only). */
export function UpdateBanner() {
  const state = useUpdateState();
  if (!hasUpdate(state) || state.skipped) return null;
  return (
    <div className="mb-4">
      <UpdateNotice state={state} />
    </div>
  );
}

export function UpdatesCard() {
  const { t } = useTranslation();
  const state = useUpdateState();
  const prefs = useIpcQuery('prefs:get');
  const setPrefs = useIpcMutation('prefs:set', ['prefs:get']);
  const [checked, setChecked] = useState(false);
  const check = async () => {
    setChecked(false);
    await call('update:check').catch(() => undefined);
    setChecked(true);
  };

  let status: string | null = null;
  if (state?.status === 'checking') status = t('update.checking');
  else if (state?.status === 'upToDate') status = t('update.upToDate', { current: state.current });
  else if (state?.status === 'error')
    status = t(`update.errors.${state.errorCode ?? 'UNKNOWN'}`, { defaultValue: state.error ?? '' });

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('update.title')}</CardTitle>
        <CardDescription>{t('update.help')}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4 text-sm">
        <div className="flex flex-wrap items-center gap-3">
          <span>{t('update.current', { current: state?.current ?? '—' })}</span>
          <Button
            size="sm"
            variant="outline"
            data-testid="update-check"
            disabled={state?.status === 'checking'}
            onClick={() => void check()}
          >
            <RefreshCw /> {t('update.check')}
          </Button>
        </div>
        {(checked || state?.status === 'checking') && status && (
          <p
            role="status"
            className={state?.status === 'error' ? 'text-destructive' : 'text-muted-foreground'}
          >
            {status}
          </p>
        )}
        {state?.checkedAt && (
          <p className="text-xs text-muted-foreground">
            {t('update.lastChecked', { at: fmtDateTime(state.checkedAt) })}
          </p>
        )}
        {hasUpdate(state) && <UpdateNotice state={state} />}
        {prefs.data && (
          <div className="flex items-center gap-3">
            <Switch
              id="auto-check-updates"
              checked={prefs.data.autoCheckUpdates}
              aria-label={t('update.auto')}
              onCheckedChange={(v) => setPrefs.mutate({ autoCheckUpdates: v })}
            />
            <div>
              <Label htmlFor="auto-check-updates">{t('update.auto')}</Label>
              <p className="text-xs text-muted-foreground">
                {state?.supported ? t('update.autoHelp') : t('update.devBuild')}
              </p>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
