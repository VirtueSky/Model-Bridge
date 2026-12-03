import { KeyRound, Plus, RotateCw, ShieldOff, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Nav } from '@/App';
import {
  CopyButton,
  EmptyState,
  PageHeader,
  QueryView,
  useConfirm,
  useErrorMessage,
} from '@/components/common';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { FieldError, Input, Label, Textarea } from '@/components/ui/input';
import { TBody, TD, TH, THead, TR, Table } from '@/components/ui/table';
import { fmtDateTime } from '@/lib/format';
import { useIpcMutation, useIpcQuery } from '@/lib/hooks';
import { FREE_TOOLS, PAID_TOOLS, TOOL_NAMES, type ToolName } from '@shared/domain';
import type { ClientView } from '@shared/ipc';

/** Tool checklist; paid tools carry a cost badge and a warning once selected. */
export function ToolPicker({
  value,
  onChange,
  idPrefix,
}: {
  value: ToolName[];
  onChange(v: ToolName[]): void;
  idPrefix: string;
}) {
  const { t } = useTranslation();
  const paidSelected = value.some((v) => PAID_TOOLS.includes(v));
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-sm font-medium">{t('clients.tools')}</legend>
      {TOOL_NAMES.map((tool) => (
        <label key={tool} className="flex items-center gap-2 text-sm" htmlFor={`${idPrefix}-${tool}`}>
          <input
            id={`${idPrefix}-${tool}`}
            type="checkbox"
            data-testid={`tool-${tool}`}
            checked={value.includes(tool)}
            onChange={(e) => onChange(e.target.checked ? [...value, tool] : value.filter((x) => x !== tool))}
          />
          <code className="font-mono text-xs">{tool}</code>
          {PAID_TOOLS.includes(tool) ? (
            <Badge variant="warning">{t('clients.paid')}</Badge>
          ) : (
            <Badge variant="secondary">{t('clients.free')}</Badge>
          )}
        </label>
      ))}
      {paidSelected && (
        <Alert variant="warning" data-testid="cost-warning">
          {t('clients.costWarning')}
        </Alert>
      )}
    </fieldset>
  );
}

/** Asks for explicit cost confirmation when newly granted tools include paid ones. */
export function usePaidConfirm() {
  const { t } = useTranslation();
  const [confirm, dialog] = useConfirm();
  const ask = async (tools: ToolName[], previously: ToolName[] = []): Promise<boolean | null> => {
    const added = tools.filter((x) => PAID_TOOLS.includes(x) && !previously.includes(x));
    if (!added.length) return false;
    const ok = await confirm({
      title: t('clients.confirmPaidTitle'),
      description: t('clients.confirmPaidBody', { tools: added.join(', ') }),
      confirmLabel: t('clients.confirmPaid'),
    });
    return ok ? true : null;
  };
  return [ask, dialog] as const;
}

export function StatusBadge({ c }: { c: ClientView }) {
  const { t } = useTranslation();
  if (c.status === 'revoked') return <Badge variant="destructive">{t('clients.status.revoked')}</Badge>;
  if (c.status === 'connected') return <Badge variant="success">{t('clients.status.connected')}</Badge>;
  return <Badge variant="secondary">{t('clients.status.configured')}</Badge>;
}

function PermissionsDialog({ client, onClose }: { client: ClientView; onClose(): void }) {
  const { t } = useTranslation();
  const [tools, setTools] = useState<ToolName[]>(client.permissions);
  const save = useIpcMutation('clients:setPermissions', ['clients:list']);
  const [askPaid, paidDialog] = usePaidConfirm();
  const message = useErrorMessage();
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        {paidDialog}
        <DialogHeader>
          <DialogTitle>{t('clients.permissionsTitle', { name: client.name })}</DialogTitle>
        </DialogHeader>
        <ToolPicker value={tools} onChange={setTools} idPrefix={`perm-${client.id}`} />
        <FieldError>{save.error ? message(save.error) : null}</FieldError>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            data-testid="save-permissions"
            onClick={async () => {
              const confirmed = await askPaid(tools, client.permissions);
              if (confirmed === null) return;
              save.mutate({ id: client.id, tools, confirmPaid: confirmed }, { onSuccess: onClose });
            }}
          >
            {t('common.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function TokenOnce({
  title,
  token,
  guide,
  onClose,
}: {
  title: string;
  token: string;
  guide?: string[];
  onClose(): void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{t('clients.tokenOnce')}</DialogDescription>
        </DialogHeader>
        <div className="flex items-center gap-2">
          <code
            className="flex-1 truncate rounded bg-muted px-2 py-1.5 font-mono text-xs"
            data-testid="new-token"
          >
            {token}
          </code>
          <CopyButton text={token} />
        </div>
        {guide && <Textarea readOnly rows={10} value={guide.join('\n')} />}
        <DialogFooter>
          <Button onClick={onClose}>{t('common.done')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function CreateDialog({ onClose }: { onClose(): void }) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [tools, setTools] = useState<ToolName[]>([...FREE_TOOLS]);
  const create = useIpcMutation('clients:createManual', ['clients:list']);
  const [askPaid, paidDialog] = usePaidConfirm();
  const message = useErrorMessage();
  if (create.data)
    return (
      <TokenOnce
        title={t('clients.created', { name: create.data.client.name })}
        token={create.data.token}
        guide={create.data.guide}
        onClose={onClose}
      />
    );
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        {paidDialog}
        <DialogHeader>
          <DialogTitle>{t('clients.createTitle')}</DialogTitle>
          <DialogDescription>{t('clients.createHelp')}</DialogDescription>
        </DialogHeader>
        <Label htmlFor="client-name">{t('clients.name')}</Label>
        <Input
          id="client-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="my-agent"
        />
        <ToolPicker value={tools} onChange={setTools} idPrefix="create" />
        <FieldError>{create.error ? message(create.error) : null}</FieldError>
        <DialogFooter>
          <Button
            disabled={!name.trim() || create.isPending}
            onClick={async () => {
              const confirmed = await askPaid(tools);
              if (confirmed === null) return;
              create.mutate({ name: name.trim(), tools, confirmPaid: confirmed });
            }}
          >
            {t('clients.create')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ClientsPage({ nav }: { nav: Nav }) {
  const { t } = useTranslation();
  const clients = useIpcQuery('clients:list', undefined, { refetchInterval: 5000 });
  const rotate = useIpcMutation('clients:rotate', ['clients:list', 'integrations:list']);
  const revoke = useIpcMutation('clients:revoke', ['clients:list', 'integrations:list']);
  const remove = useIpcMutation('clients:remove', ['clients:list', 'integrations:list']);
  const [editing, setEditing] = useState<ClientView | null>(null);
  const [creating, setCreating] = useState(false);
  const [rotated, setRotated] = useState<{ name: string; token: string } | null>(null);
  const [confirm, dialog] = useConfirm();
  const message = useErrorMessage();
  const err = rotate.error ?? revoke.error ?? remove.error;

  return (
    <>
      {dialog}
      <PageHeader
        title={t('clients.title')}
        description={t('clients.description')}
        actions={
          <>
            <Button variant="outline" onClick={() => nav.go('connections')}>
              {t('clients.oneClick')}
            </Button>
            <Button onClick={() => setCreating(true)}>
              <Plus /> {t('clients.createManual')}
            </Button>
          </>
        }
      />
      {creating && <CreateDialog onClose={() => setCreating(false)} />}
      {editing && <PermissionsDialog client={editing} onClose={() => setEditing(null)} />}
      {rotated && (
        <TokenOnce
          title={t('clients.rotated', { name: rotated.name })}
          token={rotated.token}
          onClose={() => setRotated(null)}
        />
      )}
      {err && <FieldError>{message(err)}</FieldError>}
      <QueryView
        query={clients}
        isEmpty={(d) => d.length === 0}
        empty={<EmptyState title={t('clients.empty')}>{t('clients.emptyHelp')}</EmptyState>}
      >
        {(list) => (
          <Card>
            <CardContent className="pt-4">
              <Table>
                <THead>
                  <TR>
                    <TH>{t('clients.name')}</TH>
                    <TH>{t('clients.state')}</TH>
                    <TH>{t('clients.lastSeen')}</TH>
                    <TH>{t('clients.tools')}</TH>
                    <TH>
                      <span className="sr-only">{t('common.actions')}</span>
                    </TH>
                  </TR>
                </THead>
                <TBody>
                  {list.map((c) => (
                    <TR key={c.id} data-testid={`client-${c.name}`}>
                      <TD>
                        <div className="font-medium">{c.name}</div>
                        <div className="font-mono text-xs text-muted-foreground">{c.tokenPrefix}…</div>
                        {c.integration && (
                          <Badge variant="outline">{t(`integrations.name.${c.integration}`)}</Badge>
                        )}
                      </TD>
                      <TD>
                        <StatusBadge c={c} />
                      </TD>
                      <TD className="text-xs text-muted-foreground">
                        {c.lastSeenAt ? fmtDateTime(c.lastSeenAt) : t('clients.never')}
                      </TD>
                      <TD className="max-w-64 text-xs">{c.permissions.join(', ') || '—'}</TD>
                      <TD>
                        <div className="flex justify-end gap-1">
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => setEditing(c)}
                            aria-label={t('clients.editPermissions')}
                          >
                            <KeyRound /> {t('clients.permissions')}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={t('clients.rotate')}
                            onClick={async () => {
                              if (
                                !(await confirm({
                                  title: t('clients.rotate'),
                                  description: c.integration
                                    ? t('clients.rotateIntegration')
                                    : t('clients.rotateBody'),
                                  confirmLabel: t('clients.rotate'),
                                }))
                              )
                                return;
                              const r = await rotate.mutateAsync({ id: c.id });
                              if (r.token) setRotated({ name: c.name, token: r.token });
                            }}
                          >
                            <RotateCw />
                          </Button>
                          {!c.revokedAt && (
                            <Button
                              size="sm"
                              variant="ghost"
                              aria-label={t('clients.revoke')}
                              onClick={async () => {
                                if (
                                  await confirm({
                                    title: t('clients.revoke'),
                                    description: t('clients.revokeBody', { name: c.name }),
                                    confirmLabel: t('clients.revoke'),
                                    destructive: true,
                                  })
                                )
                                  revoke.mutate({ id: c.id });
                              }}
                            >
                              <ShieldOff />
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={t('common.delete')}
                            onClick={async () => {
                              if (
                                await confirm({
                                  title: t('clients.removeTitle'),
                                  description: t('clients.removeBody', { name: c.name }),
                                  confirmLabel: t('common.delete'),
                                  destructive: true,
                                })
                              )
                                remove.mutate({ id: c.id });
                            }}
                          >
                            <Trash2 />
                          </Button>
                        </div>
                      </TD>
                    </TR>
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
