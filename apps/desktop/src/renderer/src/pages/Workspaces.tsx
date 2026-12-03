// Workspaces for delegate_task (add-cli-account-providers 8.4): folders an
// agent may run in; read-only unless writes are enabled with confirmation.
import { FolderPlus, Pencil, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EmptyState, PageHeader, QueryView, useConfirm, useErrorMessage } from '@/components/common';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { FieldError, Input, Label } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { TBody, TD, TH, THead, TR, Table } from '@/components/ui/table';
import { useIpcMutation, useIpcQuery } from '@/lib/hooks';
import { call } from '@/lib/ipc';
import type { WorkspaceView } from '@shared/ipc';

function NameCell({ w }: { w: WorkspaceView }) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(w.name);
  const rename = useIpcMutation('workspaces:rename', ['workspaces:list']);
  if (!editing)
    return (
      <span className="flex items-center gap-1.5">
        <span className="font-medium">{w.name}</span>
        <Button
          variant="ghost"
          size="sm"
          aria-label={t('workspaces.rename')}
          onClick={() => setEditing(true)}
          data-testid={`workspace-rename-${w.id}`}
        >
          <Pencil />
        </Button>
      </span>
    );
  return (
    <form
      className="flex gap-1.5"
      onSubmit={(e) => {
        e.preventDefault();
        rename.mutate({ id: w.id, name }, { onSuccess: () => setEditing(false) });
      }}
    >
      <Input
        value={name}
        autoFocus
        aria-label={t('workspaces.name')}
        onChange={(e) => setName(e.target.value)}
        data-testid={`workspace-name-${w.id}`}
      />
      <Button type="submit" size="sm" disabled={!name.trim() || rename.isPending}>
        {t('common.save')}
      </Button>
    </form>
  );
}

export function WorkspacesPage() {
  const { t } = useTranslation();
  const list = useIpcQuery('workspaces:list');
  const add = useIpcMutation('workspaces:add', ['workspaces:list']);
  const remove = useIpcMutation('workspaces:remove', ['workspaces:list']);
  const setWrite = useIpcMutation('workspaces:setAllowWrite', ['workspaces:list']);
  const [confirm, dialog] = useConfirm();
  const message = useErrorMessage();
  const [name, setName] = useState('');

  const pickAndAdd = async () => {
    const r = await call('dialog:pickDirectory', undefined);
    if (!r.path) return;
    add.mutate({ rootPath: r.path, ...(name.trim() ? { name: name.trim() } : {}) }, { onSuccess: () => setName('') });
  };

  const toggleWrite = async (w: WorkspaceView, allow: boolean) => {
    if (!allow) {
      setWrite.mutate({ id: w.id, allowWrite: false, confirm: false });
      return;
    }
    const ok = await confirm({
      title: t('workspaces.allowWriteTitle'),
      description: (
        <>
          <p>{t('workspaces.allowWriteBody', { name: w.name })}</p>
          <p className="mt-2 font-mono text-xs">{w.rootPath}</p>
          <p className="mt-2">{t('workspaces.allowWriteGit')}</p>
        </>
      ),
      confirmLabel: t('workspaces.allowWriteConfirm'),
      destructive: true,
    });
    if (ok) setWrite.mutate({ id: w.id, allowWrite: true, confirm: true });
  };

  const err = add.error ?? remove.error ?? setWrite.error;
  return (
    <>
      {dialog}
      <PageHeader title={t('workspaces.title')} description={t('workspaces.description')} />
      <Card className="mb-4 flex flex-wrap items-end gap-3 p-4">
        <div className="flex min-w-56 flex-1 flex-col gap-1.5">
          <Label htmlFor="ws-name">{t('workspaces.nameOptional')}</Label>
          <Input id="ws-name" value={name} onChange={(e) => setName(e.target.value)} data-testid="workspace-new-name" />
        </div>
        <Button onClick={() => void pickAndAdd()} disabled={add.isPending} data-testid="workspace-add">
          <FolderPlus /> {t('workspaces.add')}
        </Button>
      </Card>
      {err && (
        <div data-testid="workspace-error">
          <FieldError>{message(err)}</FieldError>
        </div>
      )}
      <QueryView
        query={list}
        isEmpty={(d) => d.length === 0}
        empty={<EmptyState title={t('workspaces.empty')}>{t('workspaces.emptyHelp')}</EmptyState>}
      >
        {(items) => (
          <Card>
            <Table>
              <THead>
                <TR>
                  <TH>{t('workspaces.name')}</TH>
                  <TH>{t('workspaces.folder')}</TH>
                  <TH>{t('workspaces.recent')}</TH>
                  <TH>{t('workspaces.allowWrite')}</TH>
                  <TH>
                    <span className="sr-only">{t('common.actions')}</span>
                  </TH>
                </TR>
              </THead>
              <TBody>
                {items.map((w) => (
                  <TR key={w.id} data-testid={`workspace-${w.id}`}>
                    <TD>
                      <NameCell w={w} />
                      <code className="text-xs text-muted-foreground">{w.id}</code>
                    </TD>
                    <TD>
                      <span className="font-mono text-xs">{w.rootPath}</span>{' '}
                      {!w.exists && <Badge variant="destructive">{t('workspaces.missing')}</Badge>}
                    </TD>
                    <TD className="text-sm" data-testid={`workspace-recent-${w.id}`}>
                      {t('workspaces.recentCounts', { read: w.recent.read, write: w.recent.write })}
                    </TD>
                    <TD>
                      <div className="flex items-center gap-2">
                        <Switch
                          checked={w.allowWrite}
                          aria-label={t('workspaces.allowWrite')}
                          onCheckedChange={(v) => void toggleWrite(w, v)}
                          data-testid={`workspace-write-${w.id}`}
                        />
                        <Badge variant={w.allowWrite ? 'warning' : 'secondary'} data-testid={`workspace-mode-${w.id}`}>
                          {w.allowWrite ? t('workspaces.writeAllowed') : t('workspaces.readOnly')}
                        </Badge>
                      </div>
                    </TD>
                    <TD className="text-right">
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={t('workspaces.remove')}
                        onClick={async () => {
                          if (
                            await confirm({
                              title: t('workspaces.removeTitle'),
                              description: t('workspaces.removeBody', { name: w.name }),
                              confirmLabel: t('common.delete'),
                              destructive: true,
                            })
                          )
                            remove.mutate({ id: w.id });
                        }}
                        data-testid={`workspace-remove-${w.id}`}
                      >
                        <Trash2 />
                      </Button>
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </Card>
        )}
      </QueryView>
      <Alert variant="info" className="mt-4">
        {t('workspaces.privacy')}
      </Alert>
    </>
  );
}
