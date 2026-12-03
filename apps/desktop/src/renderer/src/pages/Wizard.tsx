import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, Check, FolderOpen, Play } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Nav } from '@/App';
import { BillingNotice, LoadingState, ServerStateBadge, useErrorMessage } from '@/components/common';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { FieldError, Input, Label, Select } from '@/components/ui/input';
import { call } from '@/lib/ipc';
import { useIpcMutation, useIpcQuery, useServerStatus } from '@/lib/hooks';
import { cn } from '@/lib/utils';
import { IntegrationCards } from '@/pages/Connections';
import { KeyForm, PROVIDER_NAMES, TestResult } from '@/pages/Providers';
import {
  CAPABILITIES,
  PROVIDER_SUPPORTED_CAPABILITIES,
  type Capability,
  type ProviderId,
} from '@shared/domain';

const STEPS = ['keys', 'test', 'models', 'output', 'server', 'connect'] as const;
type StepId = (typeof STEPS)[number];

type TestResults = Partial<Record<ProviderId, { ok: boolean; errorCode: string | null; message: string }>>;

function StepKeys() {
  const { t } = useTranslation();
  const providers = useIpcQuery('providers:list');
  return (
    <div className="flex flex-col gap-4">
      <BillingNotice />
      {providers.data?.map((p) => (
        <Card key={p.id}>
          <CardHeader>
            <CardTitle>{PROVIDER_NAMES[p.id]}</CardTitle>
            {p.hasKey && (
              <p className="text-sm text-muted-foreground">
                {t('providers.keyStored')} <code className="font-mono">{p.maskedKey}</code>
              </p>
            )}
          </CardHeader>
          <CardContent>
            <KeyForm provider={p} />
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

function StepTest({ results, setResults }: { results: TestResults; setResults(r: TestResults): void }) {
  const { t } = useTranslation();
  const providers = useIpcQuery('providers:list');
  const withKey = providers.data?.filter((p) => p.hasKey) ?? [];
  const [running, setRunning] = useState(false);
  const run = async () => {
    setRunning(true);
    const next: TestResults = {};
    for (const p of withKey)
      next[p.id] = await call('providers:test', { providerId: p.id }).catch((e: Error) => ({
        ok: false,
        errorCode: 'PROVIDER_ERROR',
        message: e.message,
      }));
    setResults(next);
    setRunning(false);
  };
  useEffect(() => {
    if (providers.data && Object.keys(results).length === 0 && withKey.length) void run();
  }, [providers.data]);
  if (!providers.data) return <LoadingState />;
  if (!withKey.length) return <Alert variant="warning">{t('wizard.noKeys')}</Alert>;
  return (
    <div className="flex flex-col gap-3">
      {running && <LoadingState label={t('wizard.testing')} />}
      {withKey.map((p) => (
        <Card key={p.id}>
          <CardHeader>
            <CardTitle>{PROVIDER_NAMES[p.id]}</CardTitle>
          </CardHeader>
          <CardContent>
            {results[p.id] ? <TestResult provider={p} result={results[p.id]!} /> : null}
          </CardContent>
        </Card>
      ))}
      <Button variant="outline" className="w-fit" disabled={running} onClick={() => void run()}>
        {t('wizard.retest')}
      </Button>
    </div>
  );
}

function StepModels({ okProviders }: { okProviders: ProviderId[] }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const models = useIpcQuery('models:list');
  const [refreshing, setRefreshing] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const message = useErrorMessage();
  useEffect(() => {
    void (async () => {
      try {
        for (const p of okProviders) await call('models:refresh', { providerId: p });
      } catch (err) {
        setError(message(err));
      }
      setRefreshing(false);
      await qc.invalidateQueries({ queryKey: ['models:list'] });
    })();
  }, []);
  const choose = useIpcMutation('models:setDefault', ['models:list']);
  const select = async (cap: Capability, value: string) => {
    const [providerId, ...rest] = value.split('/') as [ProviderId, ...string[]];
    const modelId = rest.join('/');
    const m = models.data?.models.find((x) => x.providerId === providerId && x.modelId === modelId);
    if (m && !m.capabilities.includes(cap))
      await call('models:setCapabilities', { providerId, modelId, capabilities: [...m.capabilities, cap] });
    if (m && !m.enabled) await call('models:setEnabled', { providerId, modelId, enabled: true });
    await choose.mutateAsync({ capability: cap, scope: '*', providerId, modelId });
  };
  if (refreshing || !models.data) return <LoadingState label={t('wizard.loadingModels')} />;
  const caps = CAPABILITIES.filter((c) =>
    okProviders.some((p) => PROVIDER_SUPPORTED_CAPABILITIES[p].includes(c)),
  );
  return (
    <div className="flex flex-col gap-3">
      {error && <FieldError>{error}</FieldError>}
      <p className="text-sm text-muted-foreground">{t('wizard.modelsHelp')}</p>
      {caps.map((cap) => {
        const current = models.data.defaults.find((d) => d.capability === cap && d.scope === '*');
        const options = models.data.models.filter(
          (m) =>
            okProviders.includes(m.providerId) && PROVIDER_SUPPORTED_CAPABILITIES[m.providerId].includes(cap),
        );
        return (
          <div key={cap} className="grid items-center gap-1 sm:grid-cols-[12rem_1fr]">
            <Label htmlFor={`wz-${cap}`}>{t(`capability.${cap}`)}</Label>
            <Select
              id={`wz-${cap}`}
              data-testid={`wizard-default-${cap}`}
              value={current ? `${current.providerId}/${current.modelId}` : ''}
              onChange={(e) => e.target.value && void select(cap, e.target.value)}
            >
              <option value="">{t('models.noDefault')}</option>
              {options.map((m) => (
                <option key={`${m.providerId}/${m.modelId}`} value={`${m.providerId}/${m.modelId}`}>
                  {PROVIDER_NAMES[m.providerId]} · {m.displayName ?? m.modelId}
                </option>
              ))}
            </Select>
          </div>
        );
      })}
    </div>
  );
}

function StepOutput() {
  const { t } = useTranslation();
  const settings = useIpcQuery('settings:get');
  const update = useIpcMutation('settings:update', ['settings:get']);
  const message = useErrorMessage();
  const [dir, setDir] = useState('');
  useEffect(() => setDir(settings.data?.outputDir ?? ''), [settings.data]);
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor="wz-out">{t('settings.outputDir')}</Label>
      <div className="flex gap-2">
        <Input id="wz-out" value={dir} onChange={(e) => setDir(e.target.value)} />
        <Button
          variant="outline"
          onClick={async () => {
            const r = await call('dialog:pickDirectory', dir ? { defaultPath: dir } : undefined);
            if (r.path) setDir(r.path);
          }}
        >
          <FolderOpen /> {t('settings.browse')}
        </Button>
        <Button
          disabled={!dir || update.isPending}
          onClick={() => update.mutate({ patch: { 'output-dir': dir } })}
        >
          {t('common.save')}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">{t('settings.outputDirHelp')}</p>
      {update.isSuccess && <p className="text-sm text-success">{t('settings.saved')}</p>}
      {update.error && <FieldError>{message(update.error)}</FieldError>}
    </div>
  );
}

function StepServer() {
  const { t } = useTranslation();
  const status = useServerStatus();
  const start = useIpcMutation('server:start', ['server:status']);
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">{t('wizard.serverHelp')}</p>
      <div className="flex items-center gap-3">
        <ServerStateBadge status={status} />
        {status?.state !== 'running' && (
          <Button
            disabled={status?.state === 'starting' || start.isPending}
            onClick={() => start.mutate(undefined)}
            data-testid="wizard-start-server"
          >
            <Play /> {t('server.start')}
          </Button>
        )}
      </div>
      {status?.endpoint && (
        <code className="w-fit rounded bg-muted px-2 py-1 font-mono text-xs">{status.endpoint}</code>
      )}
      {status?.error && <Alert variant="destructive">{status.error.message}</Alert>}
    </div>
  );
}

export function Wizard({ onDone, nav }: { onDone(): void; nav: Nav }) {
  const { t } = useTranslation();
  const [index, setIndex] = useState(0);
  const [results, setResults] = useState<TestResults>({});
  const setPrefs = useIpcMutation('prefs:set', ['prefs:get']);
  const step: StepId = STEPS[index]!;
  const okProviders = (Object.entries(results) as [ProviderId, { ok: boolean }][])
    .filter(([, r]) => r.ok)
    .map(([p]) => p);
  // Step 3 is blocked unless at least one provider passed the test; failed providers are excluded from it.
  const canNext = step !== 'test' || okProviders.length > 0;

  const finish = async () => {
    await setPrefs.mutateAsync({ wizardCompleted: true });
    onDone();
    nav.go('overview');
  };

  return (
    <div className="mx-auto flex h-full max-w-3xl flex-col px-6 py-8" data-testid="wizard">
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-xl font-semibold">{t('wizard.title')}</h1>
        <Button variant="ghost" onClick={() => void finish()} data-testid="wizard-skip">
          {t('wizard.skip')}
        </Button>
      </div>
      <ol className="mb-6 flex gap-2" aria-label={t('wizard.progress')}>
        {STEPS.map((s, i) => (
          <li key={s} className="flex-1">
            <div className={cn('h-1.5 rounded-full', i <= index ? 'bg-primary' : 'bg-muted')} />
            <p
              className={cn('mt-1.5 text-xs', i === index ? 'font-medium' : 'text-muted-foreground')}
              aria-current={i === index ? 'step' : undefined}
            >
              {i + 1}. {t(`wizard.steps.${s}`)}
            </p>
          </li>
        ))}
      </ol>
      <h2 className="mb-1 text-lg font-semibold">{t(`wizard.titles.${step}`)}</h2>
      <p className="mb-4 text-sm text-muted-foreground">{t(`wizard.help.${step}`)}</p>
      <div className="flex-1" data-testid={`wizard-step-${step}`}>
        {step === 'keys' && <StepKeys />}
        {step === 'test' && <StepTest results={results} setResults={setResults} />}
        {step === 'models' && <StepModels okProviders={okProviders} />}
        {step === 'output' && <StepOutput />}
        {step === 'server' && <StepServer />}
        {step === 'connect' && <IntegrationCards only={['claude-code', 'codex']} />}
      </div>
      {step === 'test' && !canNext && Object.keys(results).length > 0 && (
        <Alert variant="warning" className="mt-4">
          {t('wizard.fixKey')}
        </Alert>
      )}
      <div className="mt-6 flex justify-between">
        <Button
          variant="outline"
          disabled={index === 0}
          onClick={() => setIndex(index - 1)}
          data-testid="wizard-back"
        >
          <ArrowLeft /> {t('wizard.back')}
        </Button>
        {index < STEPS.length - 1 ? (
          <Button disabled={!canNext} onClick={() => setIndex(index + 1)} data-testid="wizard-next">
            {t('wizard.next')} <ArrowRight />
          </Button>
        ) : (
          <Button onClick={() => void finish()} data-testid="wizard-finish">
            <Check /> {t('wizard.finish')}
          </Button>
        )}
      </div>
    </div>
  );
}
