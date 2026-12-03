import { Cable, Eye, FileCog, History as HistoryIcon, RefreshCw, Unplug } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  CopyButton,
  ExternalLink,
  PageHeader,
  QueryView,
  useConfirm,
  useErrorMessage,
} from '@/components/common';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { FieldError, Textarea } from '@/components/ui/input';
import { IpcError, call } from '@/lib/ipc';
import { fmtDateTime } from '@/lib/format';
import { useIpcMutation, useIpcQuery } from '@/lib/hooks';
import { ToolPicker, usePaidConfirm } from '@/pages/Clients';
import { FREE_TOOLS, type ToolName } from '@shared/domain';
import type { ClientView, IntegrationId, IntegrationPreview, IntegrationView } from '@shared/ipc';

/** Tools added by add-cli-account-providers; older clients do not have them yet. */
export const NEW_AGENT_TOOLS: readonly ToolName[] = ['ask_claude', 'ask_codex', 'list_workspaces', 'delegate_task'];

/** Suggests granting the new agent tools to a client that predates them (never grants silently). */
function NewToolsHint({ client }: { client: ClientView }) {
  const { t } = useTranslation();
  const [askPaid, dialog] = usePaidConfirm();
  const grant = useIpcMutation('clients:setPermissions', [...INVALIDATE]);
  const message = useErrorMessage();
  const missing = NEW_AGENT_TOOLS.filter((x) => !client.permissions.includes(x));
  if (client.revokedAt || missing.length === 0) return null;
  return (
    <Alert variant="info" data-testid={`new-tools-hint-${client.integration ?? client.id}`}>
      {dialog}
      <p>{t('integrations.newTools', { tools: missing.join(', ') })}</p>
      <Button
        size="sm"
        variant="outline"
        className="mt-2"
        disabled={grant.isPending}
        data-testid={`grant-new-tools-${client.integration ?? client.id}`}
        onClick={async () => {
          const tools = [...client.permissions, ...missing];
          const confirmed = await askPaid(tools, client.permissions);
          if (confirmed === null) return;
          grant.mutate({ id: client.id, tools, confirmPaid: confirmed });
        }}
      >
        {t('integrations.grantNewTools')}
      </Button>
      {grant.error && <FieldError>{message(grant.error)}</FieldError>}
    </Alert>
  );
}

const INVALIDATE = ['integrations:list', 'clients:list'] as const;

export function IntegrationStateBadge({ v }: { v: IntegrationView }) {
  const { t } = useTranslation();
  const variant = {
    'not-installed': 'secondary',
    'not-configured': 'outline',
    configured: 'default',
    connected: 'success',
    stale: 'warning',
    unknown: 'destructive',
  } as const;
  return (
    <Badge variant={variant[v.state]} data-testid={`integration-state-${v.id}`} data-state={v.state}>
      {t(`integrations.state.${v.state}`)}
      {v.state === 'connected' && v.lastSeenAt ? ` · ${fmtDateTime(v.lastSeenAt)}` : ''}
    </Badge>
  );
}

type Step =
  | { kind: 'tools' }
  | { kind: 'preview'; plan: IntegrationPreview }
  | { kind: 'done' }
  | { kind: 'manual'; planId: string; error: string | null };

/** Permissions → preview → confirm → apply; manual guide when automatic writing fails. */
export function ConnectFlow({
  integration,
  update,
  onClose,
}: {
  integration: IntegrationView;
  update: boolean;
  onClose(): void;
}) {
  const { t } = useTranslation();
  const [tools, setTools] = useState<ToolName[]>([...FREE_TOOLS]);
  const [step, setStep] = useState<Step>({ kind: 'tools' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [guide, setGuide] = useState<{ steps: string[]; snippet: string; revealed: boolean } | null>(null);
  const [askPaid, paidDialog] = usePaidConfirm();
  const message = useErrorMessage();
  const name = t(`integrations.name.${integration.id}`);

  const loadGuide = async (planId: string, reveal: boolean) =>
    setGuide(await call('integrations:manual', { planId, reveal }));

  const preview = async () => {
    const confirmed = await askPaid(tools);
    if (confirmed === null) return;
    setBusy(true);
    setError(null);
    try {
      const plan = await call('integrations:plan', {
        id: integration.id,
        tools,
        confirmPaid: confirmed,
        update,
      });
      if (plan.kind === 'manual') {
        setStep({ kind: 'manual', planId: plan.planId, error: null });
        await loadGuide(plan.planId, false);
      } else setStep({ kind: 'preview', plan });
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  };

  const apply = async (plan: IntegrationPreview) => {
    setBusy(true);
    setError(null);
    try {
      await call('integrations:apply', { planId: plan.planId });
      setStep({ kind: 'done' });
    } catch (err) {
      setStep({ kind: 'manual', planId: plan.planId, error: message(err) });
      await loadGuide(plan.planId, false).catch(() => undefined);
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    // Cancelling removes the temporary client/token (or restores the old token on update).
    if (step.kind === 'preview')
      await call('integrations:cancel', { planId: step.plan.planId }).catch(() => undefined);
    if (step.kind === 'manual' && !guide?.revealed)
      await call('integrations:cancel', { planId: step.planId }).catch(() => undefined);
    onClose();
  };

  return (
    <Dialog open onOpenChange={(o) => !o && void cancel()}>
      <DialogContent className="max-w-2xl" data-testid="connect-dialog">
        {paidDialog}
        <DialogHeader>
          <DialogTitle>
            {update ? t('integrations.updateTitle', { name }) : t('integrations.connectTitle', { name })}
          </DialogTitle>
          {step.kind === 'tools' && <DialogDescription>{t('integrations.toolsHelp')}</DialogDescription>}
        </DialogHeader>

        {step.kind === 'tools' && (
          <>
            <ToolPicker value={tools} onChange={setTools} idPrefix={`int-${integration.id}`} />
            <FieldError>{error}</FieldError>
            <DialogFooter>
              <Button variant="outline" onClick={() => void cancel()}>
                {t('common.cancel')}
              </Button>
              <Button disabled={busy} onClick={() => void preview()} data-testid="connect-preview">
                {t('integrations.preview')}
              </Button>
            </DialogFooter>
          </>
        )}

        {step.kind === 'preview' && (
          <>
            <div className="flex flex-col gap-2 text-sm" data-testid="connect-preview-body">
              <p>
                {step.plan.kind === 'command' ? t('integrations.willRun') : t('integrations.willEdit')}{' '}
                <code className="font-mono text-xs break-all">{step.plan.target}</code>
              </p>
              {step.plan.commands.length > 0 && (
                <Textarea
                  readOnly
                  rows={Math.min(6, step.plan.commands.length * 2)}
                  value={step.plan.commands.join('\n')}
                  aria-label={t('integrations.commands')}
                />
              )}
              <p className="font-medium">{t('integrations.entry')}</p>
              <Textarea
                readOnly
                rows={9}
                value={step.plan.entry}
                aria-label={t('integrations.entry')}
                data-testid="preview-entry"
              />
              <ul className="list-disc pl-5 text-muted-foreground">
                {step.plan.notes.map((n) => (
                  <li key={n}>{n}</li>
                ))}
                <li>{t('integrations.tokenMasked')}</li>
              </ul>
            </div>
            <FieldError>{error}</FieldError>
            <DialogFooter>
              <Button variant="outline" onClick={() => void cancel()} data-testid="connect-cancel">
                {t('common.cancel')}
              </Button>
              <Button disabled={busy} onClick={() => void apply(step.plan)} data-testid="connect-confirm">
                {t('integrations.confirm')}
              </Button>
            </DialogFooter>
          </>
        )}

        {step.kind === 'done' && (
          <>
            <Alert variant="info" data-testid="connect-done">
              <p className="font-medium">{t('integrations.doneTitle')}</p>
              <p className="mt-1">{t(`integrations.restartHint.${integration.id}`)}</p>
            </Alert>
            <DialogFooter>
              <Button onClick={onClose}>{t('common.done')}</Button>
            </DialogFooter>
          </>
        )}

        {step.kind === 'manual' && (
          <>
            {step.error && (
              <Alert variant="destructive">
                <p className="font-medium">{t('integrations.autoFailed')}</p>
                <p className="mt-1">{step.error}</p>
              </Alert>
            )}
            <p className="text-sm">{t('integrations.manualIntro')}</p>
            {guide && (
              <>
                <ol className="list-decimal pl-5 text-sm">
                  {guide.steps.map((s) => (
                    <li key={s}>{s}</li>
                  ))}
                </ol>
                <Textarea readOnly rows={8} value={guide.snippet} data-testid="manual-snippet" />
                <div className="flex gap-2">
                  {!guide.revealed ? (
                    <Button
                      variant="outline"
                      onClick={() => void loadGuide(step.planId, true)}
                      data-testid="reveal-token"
                    >
                      <Eye /> {t('integrations.revealToken')}
                    </Button>
                  ) : (
                    <CopyButton text={guide.snippet} label={t('integrations.copyConfig')} />
                  )}
                </div>
              </>
            )}
            <DialogFooter>
              <Button variant="outline" onClick={() => void cancel()}>
                {guide?.revealed ? t('common.done') : t('common.cancel')}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function IntegrationCard({
  v,
  client,
  onConnect,
}: {
  v: IntegrationView;
  client?: ClientView | undefined;
  onConnect(update: boolean): void;
}) {
  const { t } = useTranslation();
  const disconnect = useIpcMutation('integrations:disconnect', [...INVALIDATE]);
  const restore = useIpcMutation('integrations:restore', [...INVALIDATE]);
  const [confirm, dialog] = useConfirm();
  const message = useErrorMessage();
  const name = t(`integrations.name.${v.id}`);
  const configured = ['configured', 'connected', 'stale'].includes(v.state);
  const err = disconnect.error ?? restore.error;
  return (
    <Card data-testid={`integration-${v.id}`}>
      {dialog}
      <CardHeader>
        <div className="flex items-start justify-between gap-2">
          <CardTitle className="flex items-center gap-2">
            {name} {v.experimental && <Badge variant="warning">{t('integrations.experimental')}</Badge>}
          </CardTitle>
          <IntegrationStateBadge v={v} />
        </div>
        <CardDescription>
          {v.version ? `${t('integrations.version')} ${v.version}` : ''}
          {v.transport ? ` · ${v.transport.toUpperCase()}` : ''}
          {v.configuredUrl ? ` · ${v.configuredUrl}` : ''}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-2 text-sm">
        {v.state === 'not-installed' && (
          <p>
            {t('integrations.notInstalledHelp')}{' '}
            <ExternalLink href={v.installUrl}>{t('integrations.installGuide')}</ExternalLink>
          </p>
        )}
        {v.state === 'configured' && (
          <p className="text-muted-foreground">{t('integrations.waiting', { name })}</p>
        )}
        {v.state === 'stale' && v.staleReason && (
          <Alert variant="warning">{t(`integrations.stale.${v.staleReason}`)}</Alert>
        )}
        {v.state === 'unknown' && <Alert variant="destructive">{v.detail}</Alert>}
        {v.detail && v.state !== 'unknown' && v.state !== 'not-installed' && (
          <p className="text-xs text-muted-foreground">{v.detail}</p>
        )}
        {configured && client && <NewToolsHint client={client} />}
        {err && <FieldError>{err instanceof IpcError ? message(err) : String(err)}</FieldError>}
      </CardContent>
      <CardFooter className="flex-wrap">
        {v.state === 'stale' ? (
          <Button onClick={() => onConnect(true)} data-testid={`update-${v.id}`}>
            <RefreshCw /> {t('integrations.update')}
          </Button>
        ) : (
          !configured && (
            <Button
              disabled={!v.installed || v.state === 'unknown'}
              onClick={() => onConnect(false)}
              data-testid={`connect-${v.id}`}
            >
              <Cable /> {t('integrations.connect')}
            </Button>
          )
        )}
        {configured && (
          <Button
            variant="outline"
            data-testid={`disconnect-${v.id}`}
            onClick={async () => {
              if (
                await confirm({
                  title: t('integrations.disconnectTitle', { name }),
                  description: t('integrations.disconnectBody', { name }),
                  confirmLabel: t('integrations.disconnect'),
                  destructive: true,
                })
              )
                disconnect.mutate({ id: v.id });
            }}
          >
            <Unplug /> {t('integrations.disconnect')}
          </Button>
        )}
        {v.backups > 0 && (
          <Button
            variant="ghost"
            onClick={async () => {
              if (
                await confirm({
                  title: t('integrations.restoreTitle'),
                  description: t('integrations.restoreBody', { name }),
                  confirmLabel: t('integrations.restore'),
                })
              )
                restore.mutate({ id: v.id });
            }}
          >
            <HistoryIcon /> {t('integrations.restore')}
          </Button>
        )}
        {(v.state === 'unknown' || configured) && (
          <Button
            variant="ghost"
            onClick={() => void call('integrations:openConfig', { id: v.id }).catch(() => undefined)}
          >
            <FileCog /> {t('integrations.openConfig')}
          </Button>
        )}
      </CardFooter>
    </Card>
  );
}

export function IntegrationCards({ only }: { only?: IntegrationId[] }) {
  const list = useIpcQuery('integrations:list', undefined, { refetchInterval: 5000 });
  const clients = useIpcQuery('clients:list');
  const [flow, setFlow] = useState<{ v: IntegrationView; update: boolean } | null>(null);
  return (
    <>
      {flow && (
        <ConnectFlow
          integration={flow.v}
          update={flow.update}
          onClose={() => {
            setFlow(null);
            void list.refetch();
          }}
        />
      )}
      <QueryView query={list}>
        {(items) => (
          <div className="grid gap-4 xl:grid-cols-3">
            {items
              .filter((v) => !only || only.includes(v.id))
              .map((v) => (
                <IntegrationCard
                  key={v.id}
                  v={v}
                  client={clients.data?.find((c) => c.id === v.clientId)}
                  onConnect={(update) => setFlow({ v, update })}
                />
              ))}
          </div>
        )}
      </QueryView>
    </>
  );
}

export function ConnectionsPage() {
  const { t } = useTranslation();
  return (
    <>
      <PageHeader title={t('integrations.title')} description={t('integrations.description')} />
      <IntegrationCards />
    </>
  );
}
