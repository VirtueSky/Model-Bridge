// Saved accounts of one provider: switch, add, rename, remove. Used by the CLI
// account cards (separate logins) and the API-key cards (separate keys).
import { ArrowLeftRight, LogIn, Pencil, Plus, TerminalSquare, Trash2 } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useConfirm, useErrorMessage } from '@/components/common';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { FieldError, Input, Label } from '@/components/ui/input';
import { useIpcMutation } from '@/lib/hooks';
import type { InvokeChannel } from '@shared/channels';
import { isCliProvider, type ProviderId } from '@shared/domain';
import type { AccountView } from '@shared/ipc';

const REFRESH: InvokeChannel[] = ['cli:list', 'providers:list', 'overview:get'];

export function AccountSwitcher({
  providerId,
  accounts,
  onSwitched,
}: {
  providerId: ProviderId;
  accounts: AccountView[];
  onSwitched?: () => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const cli = isCliProvider(providerId) ? providerId : null;
  const [confirm, dialog] = useConfirm();
  const message = useErrorMessage();
  const activate = useIpcMutation('accounts:activate', REFRESH);
  const add = useIpcMutation('accounts:add', REFRESH);
  const rename = useIpcMutation('accounts:rename', REFRESH);
  const remove = useIpcMutation('accounts:remove', REFRESH);
  const login = useIpcMutation('cli:openLogin');
  const [adding, setAdding] = useState(false);
  const [label, setLabel] = useState('');
  const [key, setKey] = useState('');
  const [editing, setEditing] = useState<{ id: string; label: string } | null>(null);

  const nameOf = (a: AccountView) =>
    a.label || t(a.isDefault ? (cli ? 'accounts.defaultCli' : 'accounts.defaultKey') : 'accounts.unnamedKey');
  const busy = activate.isPending || remove.isPending || rename.isPending;
  const error = activate.error ?? remove.error ?? rename.error ?? login.error;

  const submitAdd = async () => {
    const created = await add.mutateAsync({ providerId, label: label.trim(), ...(cli ? {} : { key: key.trim() }) });
    setAdding(false);
    setLabel('');
    setKey('');
    if (cli) login.mutate({ providerId: cli, accountId: created.id });
  };

  return (
    <section className="flex flex-col gap-2 border-t pt-3" aria-labelledby={`${id}-title`} data-testid={`accounts-${providerId}`}>
      {dialog}
      <h3 id={`${id}-title`} className="text-sm font-medium">
        {t('accounts.switcherTitle')}
      </h3>
      <p className="text-xs text-muted-foreground">{t('accounts.switcherHint')}</p>
      {!accounts.some((a) => a.active) && <p className="text-sm">{t('accounts.noneInUse')}</p>}
      <ul className="flex flex-col divide-y rounded-md border">
        {accounts.map((a) => (
          <li
            key={a.id}
            className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm"
            data-testid={`account-row-${a.id}`}
            data-active={a.active}
          >
            {editing?.id === a.id ? (
              <form
                className="flex flex-1 gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  rename.mutate(
                    { providerId, accountId: a.id, label: editing.label.trim() },
                    { onSuccess: () => setEditing(null) },
                  );
                }}
              >
                <Input
                  autoFocus
                  maxLength={60}
                  aria-label={t('accounts.accountName')}
                  value={editing.label}
                  onChange={(e) => setEditing({ id: a.id, label: e.target.value })}
                />
                <Button type="submit" size="sm" disabled={!editing.label.trim() || busy}>
                  {t('common.save')}
                </Button>
                <Button type="button" size="sm" variant="outline" onClick={() => setEditing(null)}>
                  {t('common.cancel')}
                </Button>
              </form>
            ) : (
              <>
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2 font-medium">
                    {nameOf(a)}
                    {a.active && <Badge variant="success">{t('accounts.inUse')}</Badge>}
                    {cli && a.authStatus !== 'logged_in' && (
                      <Badge variant={a.authStatus === 'logged_out' ? 'destructive' : 'warning'}>
                        {t(`accounts.auth.${a.authStatus}`)}
                      </Badge>
                    )}
                  </p>
                  {(a.identity ?? a.maskedKey) && (
                    <p className="font-mono text-xs text-muted-foreground">{a.identity ?? a.maskedKey}</p>
                  )}
                </div>
                <div className="flex items-center gap-1">
                  {!a.active && (
                    <Button
                      size="sm"
                      disabled={busy}
                      onClick={() => activate.mutate({ providerId, accountId: a.id }, { onSuccess: () => onSwitched?.() })}
                      data-testid={`account-use-${a.id}`}
                    >
                      <ArrowLeftRight /> {t('accounts.use')}
                    </Button>
                  )}
                  {cli && !a.active && a.authStatus !== 'logged_in' && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={login.isPending}
                      aria-label={`${t('accounts.login')}: ${nameOf(a)}`}
                      title={t('accounts.login')}
                      onClick={() => login.mutate({ providerId: cli, accountId: a.id })}
                    >
                      <LogIn />
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={`${t('accounts.renameAccount')}: ${nameOf(a)}`}
                    title={t('accounts.renameAccount')}
                    onClick={() => setEditing({ id: a.id, label: a.label })}
                  >
                    <Pencil />
                  </Button>
                  {!a.active && !(cli && a.isDefault) && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      aria-label={`${t('accounts.removeAccount')}: ${nameOf(a)}`}
                      title={t('accounts.removeAccount')}
                      data-testid={`account-remove-${a.id}`}
                      onClick={async () => {
                        if (
                          await confirm({
                            title: t('accounts.removeAccountTitle', { name: nameOf(a) }),
                            description: t(cli ? 'accounts.removeAccountCli' : 'accounts.removeAccountKey'),
                            confirmLabel: t('common.delete'),
                            destructive: true,
                          })
                        )
                          remove.mutate({ providerId, accountId: a.id });
                      }}
                    >
                      <Trash2 />
                    </Button>
                  )}
                </div>
              </>
            )}
          </li>
        ))}
      </ul>
      {error && <FieldError>{message(error)}</FieldError>}
      {login.isSuccess && (
        <p className="flex items-center gap-1.5 text-sm" role="status">
          <TerminalSquare className="size-4" /> {t('accounts.loginOpened')}
        </p>
      )}
      {adding ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void submitAdd().catch(() => undefined);
          }}
        >
          <Label htmlFor={`${id}-label`}>{t('accounts.accountName')}</Label>
          <Input
            id={`${id}-label`}
            autoFocus
            maxLength={60}
            placeholder={t('accounts.accountNamePlaceholder')}
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            data-testid={`account-add-label-${providerId}`}
          />
          {cli ? (
            <p className="text-xs text-muted-foreground">{t('accounts.addHint')}</p>
          ) : (
            <>
              <Label htmlFor={`${id}-key`}>{t('providers.addKey')}</Label>
              <Input
                id={`${id}-key`}
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={key}
                onChange={(e) => setKey(e.target.value)}
                data-testid={`account-add-key-${providerId}`}
              />
            </>
          )}
          <FieldError>{add.error ? message(add.error) : null}</FieldError>
          <div className="flex gap-2">
            <Button
              type="submit"
              size="sm"
              disabled={!label.trim() || (!cli && key.trim().length < 8) || add.isPending}
              data-testid={`account-add-save-${providerId}`}
            >
              {t(cli ? 'accounts.addAndLogin' : 'common.save')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                setAdding(false);
                setKey('');
                add.reset();
              }}
            >
              {t('common.cancel')}
            </Button>
          </div>
        </form>
      ) : (
        <Button
          variant="outline"
          size="sm"
          className="w-fit"
          onClick={() => setAdding(true)}
          data-testid={`account-add-${providerId}`}
        >
          <Plus /> {t(cli ? 'accounts.addAccount' : 'accounts.addKeyAccount')}
        </Button>
      )}
    </section>
  );
}
