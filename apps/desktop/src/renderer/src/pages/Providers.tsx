import { CheckCircle2, ChevronRight, KeyRound, PlugZap, Trash2, XCircle } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  BillingNotice,
  ExternalLink,
  PageHeader,
  QueryView,
  useConfirm,
  useErrorMessage,
} from '@/components/common';
import { AccountSwitcher } from '@/components/account-switcher';
import { AccountCard, SubscriptionNotice } from '@/components/accounts';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { FieldError, Input, Label } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { fmtDateTime } from '@/lib/format';
import { useIpcMutation, useIpcQuery } from '@/lib/hooks';
import { call } from '@/lib/ipc';
import { useQueryClient } from '@tanstack/react-query';
import type { ProviderView } from '@shared/ipc';

export const PROVIDER_NAMES = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  'claude-cli': 'Claude Code (account)',
  'codex-cli': 'Codex (account)',
} as const;

/** Key entry: the full key goes to main once and is never sent back. */
export function KeyForm({
  provider,
  onSaved,
}: {
  provider: ProviderView;
  onSaved?: (testOk: boolean) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [key, setKey] = useState('');
  const save = useIpcMutation('providers:setKey', ['providers:list', 'overview:get']);
  const test = useIpcMutation('providers:test', ['providers:list']);
  const message = useErrorMessage();
  const [result, setResult] = useState<{ ok: boolean; errorCode: string | null; message: string } | null>(
    null,
  );

  const submit = async () => {
    setResult(null);
    await save.mutateAsync({ providerId: provider.id, key: key.trim() });
    setKey('');
    const r = await test.mutateAsync({ providerId: provider.id });
    setResult(r);
    onSaved?.(r.ok);
  };

  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        void submit().catch(() => undefined);
      }}
    >
      <Label htmlFor={`${id}-key`}>
        {provider.hasKey ? t('providers.replaceKey') : t('providers.addKey')}
      </Label>
      <div className="flex gap-2">
        <Input
          id={`${id}-key`}
          type="password"
          autoComplete="off"
          spellCheck={false}
          placeholder={provider.id === 'openai' ? 'sk-…' : 'sk-ant-…'}
          value={key}
          onChange={(e) => setKey(e.target.value)}
          aria-invalid={Boolean(save.error)}
          data-testid={`key-input-${provider.id}`}
        />
        <Button
          type="submit"
          disabled={key.trim().length < 8 || save.isPending || test.isPending}
          data-testid={`key-save-${provider.id}`}
        >
          <KeyRound /> {save.isPending || test.isPending ? t('providers.saving') : t('providers.saveAndTest')}
        </Button>
      </div>
      <FieldError>{save.error ? message(save.error) : null}</FieldError>
      {result && <TestResult provider={provider} result={result} />}
    </form>
  );
}

export function TestResult({
  provider,
  result,
}: {
  provider: ProviderView;
  result: { ok: boolean; errorCode: string | null };
}) {
  const { t } = useTranslation();
  return result.ok ? (
    <p
      className="flex items-center gap-1.5 text-sm text-success"
      role="status"
      data-testid={`test-ok-${provider.id}`}
    >
      <CheckCircle2 className="size-4" /> {t('providers.testOk')}
    </p>
  ) : (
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
        <KeyForm provider={p} />
        <div className="flex flex-wrap gap-2">
          {p.hasKey && (
            <>
              <Button
                variant="outline"
                size="sm"
                disabled={test.isPending}
                onClick={() => test.mutate({ providerId: p.id })}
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
        {test.data && <TestResult provider={p} result={test.data} />}
        {p.accounts.length > 0 && (
          <AccountSwitcher
            providerId={p.id}
            accounts={p.accounts}
            onSwitched={() => test.mutate({ providerId: p.id })}
          />
        )}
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
