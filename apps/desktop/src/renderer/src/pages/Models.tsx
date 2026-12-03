import { Plus, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EmptyState, PageHeader, QueryView, useErrorMessage } from '@/components/common';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FieldError, Input, Label, Select } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { TBody, TD, TH, THead, TR, Table } from '@/components/ui/table';
import { fmtDateTime } from '@/lib/format';
import { useIpcMutation, useIpcQuery } from '@/lib/hooks';
import { PROVIDER_NAMES } from '@/pages/Providers';
import {
  CAPABILITIES,
  PROVIDER_IDS,
  PROVIDER_SUPPORTED_CAPABILITIES,
  type Capability,
  type ProviderId,
} from '@shared/domain';
import type { ModelDefaultView, ModelView } from '@shared/ipc';

const MODEL_QUERIES = ['models:list'] as const;

/** Global default model per capability (used by the Models screen and the wizard). */
export function DefaultsCard({ models, defaults }: { models: ModelView[]; defaults: ModelDefaultView[] }) {
  const { t } = useTranslation();
  const setDefault = useIpcMutation('models:setDefault', [...MODEL_QUERIES]);
  const clear = useIpcMutation('models:clearDefault', [...MODEL_QUERIES]);
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('models.defaults')}</CardTitle>
        <CardDescription>{t('models.defaultsHelp')}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3 sm:grid-cols-2">
        {CAPABILITIES.map((cap) => {
          const options = models.filter((m) => m.enabled && m.capabilities.includes(cap));
          const current = defaults.find((d) => d.capability === cap && d.scope === '*');
          const value = current ? `${current.providerId}/${current.modelId}` : '';
          return (
            <div key={cap} className="flex flex-col gap-1">
              <Label htmlFor={`def-${cap}`}>{t(`capability.${cap}`)}</Label>
              <Select
                id={`def-${cap}`}
                data-testid={`default-${cap}`}
                value={value}
                disabled={options.length === 0}
                onChange={(e) => {
                  const v = e.target.value;
                  if (!v) return clear.mutate({ capability: cap, scope: '*' });
                  const [providerId, ...rest] = v.split('/');
                  setDefault.mutate({
                    capability: cap,
                    scope: '*',
                    providerId: providerId as ProviderId,
                    modelId: rest.join('/'),
                  });
                }}
              >
                <option value="">
                  {options.length ? t('models.noDefault') : t('models.noEnabledModel')}
                </option>
                {options.map((m) => (
                  <option key={`${m.providerId}/${m.modelId}`} value={`${m.providerId}/${m.modelId}`}>
                    {PROVIDER_NAMES[m.providerId]} · {m.displayName ?? m.modelId}
                  </option>
                ))}
              </Select>
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}

function AddModelDialog({ open, onOpenChange }: { open: boolean; onOpenChange(o: boolean): void }) {
  const { t } = useTranslation();
  const [providerId, setProvider] = useState<ProviderId>('openai');
  const [modelId, setModelId] = useState('');
  const [caps, setCaps] = useState<Capability[]>(['text']);
  const add = useIpcMutation('models:add', [...MODEL_QUERIES]);
  const message = useErrorMessage();
  const supported = PROVIDER_SUPPORTED_CAPABILITIES[providerId];
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('models.addTitle')}</DialogTitle>
        </DialogHeader>
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            add.mutate(
              {
                providerId,
                modelId: modelId.trim(),
                capabilities: caps.filter((c) => supported.includes(c)),
              },
              {
                onSuccess: () => {
                  setModelId('');
                  onOpenChange(false);
                },
              },
            );
          }}
        >
          <Label htmlFor="add-provider">{t('models.provider')}</Label>
          <Select
            id="add-provider"
            value={providerId}
            onChange={(e) => setProvider(e.target.value as ProviderId)}
          >
            {PROVIDER_IDS.map((p) => (
              <option key={p} value={p}>
                {PROVIDER_NAMES[p]}
              </option>
            ))}
          </Select>
          <Label htmlFor="add-model">{t('models.modelId')}</Label>
          <Input
            id="add-model"
            value={modelId}
            onChange={(e) => setModelId(e.target.value)}
            placeholder="gpt-…"
          />
          <fieldset className="flex flex-wrap gap-3">
            <legend className="mb-1 text-sm font-medium">{t('models.capabilities')}</legend>
            {supported.map((c) => (
              <label key={c} className="flex items-center gap-1.5 text-sm">
                <input
                  type="checkbox"
                  checked={caps.includes(c)}
                  onChange={(e) => setCaps(e.target.checked ? [...caps, c] : caps.filter((x) => x !== c))}
                />
                {t(`capability.${c}`)}
              </label>
            ))}
          </fieldset>
          <FieldError>{add.error ? message(add.error) : null}</FieldError>
          <DialogFooter>
            <Button type="submit" disabled={!modelId.trim() || caps.length === 0 || add.isPending}>
              {t('models.add')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ModelRow({ m, defaults }: { m: ModelView; defaults: ModelDefaultView[] }) {
  const { t } = useTranslation();
  const setCaps = useIpcMutation('models:setCapabilities', [...MODEL_QUERIES]);
  const enable = useIpcMutation('models:setEnabled', [...MODEL_QUERIES]);
  const message = useErrorMessage();
  const supported = PROVIDER_SUPPORTED_CAPABILITIES[m.providerId];
  const isDefault = defaults.filter((d) => d.providerId === m.providerId && d.modelId === m.modelId);
  return (
    <TR data-testid={`model-${m.modelId}`}>
      <TD>
        <div className="font-medium">{m.displayName ?? m.modelId}</div>
        <div className="font-mono text-xs text-muted-foreground">{m.modelId}</div>
        {(enable.error || setCaps.error) && <FieldError>{message(enable.error ?? setCaps.error)}</FieldError>}
      </TD>
      <TD>
        <div className="flex flex-wrap gap-1">
          {supported.map((c) => {
            const on = m.capabilities.includes(c);
            return (
              <button
                key={c}
                type="button"
                aria-pressed={on}
                onClick={() =>
                  setCaps.mutate({
                    providerId: m.providerId,
                    modelId: m.modelId,
                    capabilities: on ? m.capabilities.filter((x) => x !== c) : [...m.capabilities, c],
                  })
                }
                className={`rounded-full border px-2 py-0.5 text-xs ${on ? 'border-primary bg-primary/10 text-primary' : 'text-muted-foreground'}`}
              >
                {t(`capability.${c}`)}
              </button>
            );
          })}
        </div>
        {m.needsConfig && (
          <Badge variant="warning" className="mt-1">
            {t('models.needsConfig')}
          </Badge>
        )}
      </TD>
      <TD>
        <Switch
          checked={m.enabled}
          aria-label={t('common.enabled')}
          disabled={m.needsConfig && !m.enabled}
          onCheckedChange={(v) => enable.mutate({ providerId: m.providerId, modelId: m.modelId, enabled: v })}
        />
      </TD>
      <TD>
        {isDefault.map((d) => (
          <Badge key={`${d.capability}${d.scope}`} className="mr-1">
            {t(`capability.${d.capability}`)}
          </Badge>
        ))}
      </TD>
      <TD className="text-xs text-muted-foreground">
        {t(`models.source.${m.source}`)} · {t(`models.validation.${m.validation}`)}
        <br />
        {fmtDateTime(m.checkedAt)}
      </TD>
    </TR>
  );
}

export function ModelsPage() {
  const { t } = useTranslation();
  const list = useIpcQuery('models:list');
  const providers = useIpcQuery('providers:list');
  const refresh = useIpcMutation('models:refresh', [...MODEL_QUERIES]);
  const message = useErrorMessage();
  const [adding, setAdding] = useState(false);
  return (
    <>
      <PageHeader
        title={t('models.title')}
        description={t('models.description')}
        actions={
          <>
            {providers.data
              ?.filter((p) => p.hasKey)
              .map((p) => (
                <Button
                  key={p.id}
                  variant="outline"
                  disabled={refresh.isPending}
                  onClick={() => refresh.mutate({ providerId: p.id })}
                >
                  <RefreshCw /> {t('models.refresh', { provider: PROVIDER_NAMES[p.id] })}
                </Button>
              ))}
            <Button onClick={() => setAdding(true)}>
              <Plus /> {t('models.add')}
            </Button>
          </>
        }
      />
      <AddModelDialog open={adding} onOpenChange={setAdding} />
      {refresh.error && <FieldError>{message(refresh.error)}</FieldError>}
      {refresh.data && (
        <p className="mb-3 text-sm text-muted-foreground">
          {t('models.refreshed', { added: refresh.data.added, total: refresh.data.total })}
        </p>
      )}
      <QueryView
        query={list}
        isEmpty={(d) => d.models.length === 0}
        empty={<EmptyState title={t('models.empty')}>{t('models.emptyHelp')}</EmptyState>}
      >
        {(d) => (
          <div className="flex flex-col gap-4">
            <DefaultsCard models={d.models} defaults={d.defaults} />
            {PROVIDER_IDS.map((pid) => {
              const models = d.models.filter((m) => m.providerId === pid);
              if (!models.length) return null;
              return (
                <Card key={pid}>
                  <CardHeader>
                    <CardTitle>{PROVIDER_NAMES[pid]}</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <Table>
                      <THead>
                        <TR>
                          <TH>{t('models.model')}</TH>
                          <TH>{t('models.capabilities')}</TH>
                          <TH>{t('common.enabled')}</TH>
                          <TH>{t('models.default')}</TH>
                          <TH>{t('models.metadata')}</TH>
                        </TR>
                      </THead>
                      <TBody>
                        {models.map((m) => (
                          <ModelRow key={m.modelId} m={m} defaults={d.defaults} />
                        ))}
                      </TBody>
                    </Table>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}
      </QueryView>
    </>
  );
}
