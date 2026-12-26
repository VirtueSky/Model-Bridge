import { CheckCircle2, ChevronRight, KeyRound, PlugZap, Trash2, XCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BillingNotice, ExternalLink, PageHeader, QueryView, useConfirm } from '@/components/common';
import { AccountCard, SubscriptionNotice } from '@/components/accounts';
import { KeyFields } from '@/components/key-fields';
import { KeyList } from '@/components/key-list';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import { fmtDateTime } from '@/lib/format';
import { useIpcMutation, useIpcQuery } from '@/lib/hooks';
import { call } from '@/lib/ipc';
import { useQueryClient } from '@tanstack/react-query';
import type { AccountView, IpcResponse, ProviderView } from '@shared/ipc';

export const PROVIDER_NAMES = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  'claude-cli': 'Claude Code (account)',
  'codex-cli': 'Codex (account)',
} as const;

type Result = Pick<IpcResponse<'providers:test'>, 'ok' | 'errorCode'> & { missingDefaults?: string[] };

/** Sets or replaces the key in use, then tests it. */
export function KeyForm({
  provider,
  onResult,
}: {
  provider: ProviderView;
  /** Shows the result instead of this form, which may be gone by then. */
  onResult?: (r: Result) => void;
}) {
  const { t } = useTranslation();
  const save = useIpcMutation('providers:setKey', ['providers:list', 'overview:get']);
  const test = useIpcMutation('providers:test', ['providers:list']);
  const [result, setResult] = useState<Result | null>(null);
  const inUse = provider.accounts.find((a) => a.active);
  const pending = save.isPending || test.isPending;

  return (
    <div className="flex flex-col gap-2">
      <KeyFields
        // A key saved here or elsewhere changes the starting point.
        key={inUse?.id}
        providerId={provider.id}
        initial={inUse?.baseUrl ? inUse : undefined}
        keyLabel={provider.hasKey ? t('providers.replaceKey') : t('providers.addKey')}
        submitLabel={
          <>
            <KeyRound /> {pending ? t('providers.saving') : t('providers.saveAndTest')}
          </>
        }
        pending={pending}
        error={save.error}
        onSubmit={async ({ key, baseUrl }) => {
          setResult(null);
          await save.mutateAsync({ providerId: provider.id, key, baseUrl });
          const r = await test.mutateAsync({ providerId: provider.id });
          (onResult ?? setResult)(r);
        }}
        testId={{ key: `key-input-${provider.id}`, save: `key-save-${provider.id}`, prefix: `key-server-${provider.id}` }}
      />
      {result && <TestResult provider={provider} result={result} />}
    </div>
  );
}

/** What went wrong with a key of a custom server, in terms of that server. */
const CUSTOM_ERRORS: Record<string, string> = {
  PROVIDER_AUTH_FAILED: 'keys.errorAuth',
  MODEL_UNAVAILABLE: 'keys.errorNoList',
  INTERNAL_ERROR: 'keys.errorUnreachable',
  TIMEOUT: 'keys.errorUnreachable',
};

export function TestResult({
  provider,
  result,
  account = provider.accounts.find((a) => a.active),
}: {
  provider: ProviderView;
  result: Result;
  account?: AccountView | undefined;
}) {
  const { t } = useTranslation();
  const missing = result.missingDefaults ?? [];
  if (result.ok)
    return (
      <div className="flex flex-col gap-2">
        <p
          className="flex items-center gap-1.5 text-sm text-success"
          role="status"
          data-testid={`test-ok-${provider.id}`}
        >
          <CheckCircle2 className="size-4" /> {t('providers.testOk')}
        </p>
        {missing.length > 0 && account?.active && (
          <Alert variant="warning" data-testid={`test-missing-${provider.id}`}>
            {t('keys.missingDefaults', { models: missing.join(', ') })}
          </Alert>
        )}
      </div>
    );
  const customError = account?.baseUrl ? CUSTOM_ERRORS[result.errorCode ?? ''] : undefined;
  if (customError)
    return (
      <Alert variant="destructive" data-testid={`test-fail-${provider.id}`}>
        <p className="flex items-center gap-1.5 font-medium">
          <XCircle className="size-4 shrink-0" /> {t(customError)}
        </p>
        <p className="mt-1 font-mono text-xs break-all">
          {account?.maskedKey} → {account?.baseUrl}
        </p>
      </Alert>
    );
  return (
    <Alert variant="destructive" data-testid={`test-fail-${provider.id}`}>
      <p className="flex items-center gap-1.5 font-medium">
        <XCircle className="size-4" />{' '}
        {t(`errors.${result.errorCode ?? 'PROVIDER_ERROR'}`, { defaultValue: result.errorCode ?? '' })}
      </p>
      <p className="mt-1">
        {t('providers.checkKeyAt')}{' '}
        <ExternalLink href={provider.keysUrl}>
          {t('providers.keysPage', { provider: PROVIDER_NAMES[provider.id] })}
        </ExternalLink>
      </p>
    </Alert>
  );
}

function ProviderCard({ p }: { p: ProviderView }) {
  const { t } = useTranslation();
  const [confirm, dialog] = useConfirm();
  const remove = useIpcMutation('providers:removeKey', ['providers:list', 'overview:get']);
  const test = useIpcMutation('providers:test', ['providers:list']);
  const enable = useIpcMutation('providers:setEnabled', ['providers:list']);
  const models = useIpcMutation('models:refresh', ['models:list']);
  const [result, setResult] = useState<{ accountId: string | undefined; r: Result } | null>(null);
  const show = (r: Result, accountId?: string) => {
    setResult({ accountId, r });
    // The key in use decides which models exist (free; new ones start disabled).
    if (r.ok && !accountId) models.mutate({ providerId: p.id });
  };
  const run = (accountId?: string) => {
    setResult(null);
    test.mutate(
      { providerId: p.id, ...(accountId ? { accountId } : {}) },
      { onSuccess: (r) => show(r, accountId) },
    );
  };
  const tested = result?.accountId ? p.accounts.find((a) => a.id === result.accountId) : undefined;
  return (
    <Card data-testid={`provider-${p.id}`}>
      {dialog}
      <CardHeader className="flex-row items-start justify-between">
        <div>
          <CardTitle>{PROVIDER_NAMES[p.id]}</CardTitle>
          <CardDescription className="mt-1">
            {p.hasKey ? (
              <>
                {t('providers.keyStored')} <code className="font-mono">{p.maskedKey}</code>
              </>
            ) : (
              t('providers.noKey')
            )}
          </CardDescription>
        </div>
        <div className="flex items-center gap-2 text-sm">
          <span className="text-muted-foreground" id={`en-${p.id}`}>
            {t('common.enabled')}
          </span>
          <Switch
            checked={p.enabled}
            aria-labelledby={`en-${p.id}`}
            onCheckedChange={(v) => enable.mutate({ providerId: p.id, enabled: v })}
          />
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {p.lastTestAt && (
          <p className="text-sm">
            {t('providers.lastTest')}:{' '}
            {p.lastTestResult === 'ok' ? (
              <Badge variant="success">OK</Badge>
            ) : (
              <Badge variant="destructive">{p.lastTestResult}</Badge>
            )}{' '}
            <span className="text-muted-foreground">{fmtDateTime(p.lastTestAt)}</span>
          </p>
        )}
        {p.accounts.length === 0 && <KeyForm provider={p} onResult={show} />}
        <div className="flex flex-wrap gap-2">
          {p.hasKey && (
            <>
              <Button
                variant="outline"
                size="sm"
                disabled={test.isPending}
                onClick={() => run()}
              >
                <PlugZap /> {t('providers.test')}
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={async () => {
                  if (
                    await confirm({
                      title: t('providers.removeTitle'),
                      description: t('providers.removeBody', { provider: PROVIDER_NAMES[p.id] }),
                      confirmLabel: t('common.delete'),
                      destructive: true,
                    })
                  )
                    remove.mutate({ providerId: p.id });
                }}
              >
                <Trash2 /> {t('providers.removeKey')}
              </Button>
            </>
          )}
          <ExternalLink href={p.keysUrl}>
            {t('providers.keysPage', { provider: PROVIDER_NAMES[p.id] })}
          </ExternalLink>
        </div>
        {result && (!result.accountId || tested) && (
          <TestResult provider={p} result={result.r} {...(tested ? { account: tested } : {})} />
        )}
        {p.accounts.length > 0 && <KeyList provider={p} testing={test.isPending} onTest={run} />}
      </CardContent>
    </Card>
  );
}

/** CLI accounts; checks them once when nothing was checked yet (free: never calls a model). */
export function useCliAccounts() {
  const qc = useQueryClient();
  const accounts = useIpcQuery('cli:list');
  const checked = useRef(false);
  useEffect(() => {
    if (!accounts.data || checked.current) return;
    checked.current = true;
    if (accounts.data.some((p) => !p.checkedAt))
      void call('cli:check', undefined)
        .then((list) => qc.setQueryData(['cli:list', null], list))
        .catch(() => undefined);
  }, [accounts.data, qc]);
  return accounts;
}

export function ProvidersPage() {
  const { t } = useTranslation();
  const providers = useIpcQuery('providers:list');
  const accounts = useCliAccounts();
  return (
    <>
      <PageHeader title={t('providers.title')} description={t('accounts.description')} />
      <section className="mb-8 flex flex-col gap-4" aria-labelledby="accounts-heading">
        <h2 id="accounts-heading" className="text-base font-semibold">
          {t('accounts.title')}
        </h2>
        <SubscriptionNotice />
        <QueryView query={accounts}>
          {(list) => (
            <div className="grid gap-4 xl:grid-cols-2">
              {list.map((p) => (
                <AccountCard key={p.id} p={p} />
              ))}
            </div>
          )}
        </QueryView>
      </section>
      <details className="group" data-testid="advanced-api-keys">
        <summary className="mb-4 flex cursor-pointer list-none items-center gap-1.5 text-base font-semibold">
          <ChevronRight className="size-4 transition-transform group-open:rotate-90" />
          {t('accounts.advanced')}
        </summary>
        <p className="mb-4 text-sm text-muted-foreground">{t('providers.description')}</p>
        <div className="mb-4">
          <BillingNotice />
        </div>
        <QueryView query={providers}>
          {(list) => (
            <div className="grid gap-4 xl:grid-cols-2">
              {list.map((p) => (
                <ProviderCard key={p.id} p={p} />
              ))}
            </div>
          )}
        </QueryView>
      </details>
    </>
  );
}
