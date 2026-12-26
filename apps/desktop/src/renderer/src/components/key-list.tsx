// The saved API keys of one provider, each with its own server: switch, test,
// add, edit, remove.
import { ArrowLeftRight, Pencil, PlugZap, Plus, Trash2 } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useConfirm, useErrorMessage } from '@/components/common';
import { hostOf, KeyFields, type KeyValues } from '@/components/key-fields';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { FieldError } from '@/components/ui/input';
import { useIpcMutation } from '@/lib/hooks';
import type { InvokeChannel } from '@shared/channels';
import type { AccountView, ProviderView } from '@shared/ipc';

const REFRESH: InvokeChannel[] = ['providers:list', 'overview:get'];

export function KeyList({
  provider,
  testing,
  onTest,
}: {
  provider: ProviderView;
  testing: boolean;
  /** Tests an account; without an id, the one in use. */
  onTest(accountId?: string): void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const providerId = provider.id;
  const [confirm, dialog] = useConfirm();
  const message = useErrorMessage();
  const activate = useIpcMutation('accounts:activate', REFRESH);
  const add = useIpcMutation('accounts:add', REFRESH);
  const update = useIpcMutation('accounts:update', REFRESH);
  const remove = useIpcMutation('accounts:remove', REFRESH);
  /** An account id, or `new`. */
  const [open, setOpen] = useState<string | null>(null);
  const [useNow, setUseNow] = useState(true);
  const busy = activate.isPending || remove.isPending || testing;
  const error = activate.error ?? remove.error;

  const nameOf = (a: AccountView) =>
    a.label || (a.baseUrl ? hostOf(providerId, a.baseUrl) : t(a.isDefault ? 'accounts.defaultKey' : 'accounts.unnamedKey'));
  const show = (form: string | null) => {
    add.reset();
    update.reset();
    setUseNow(true);
    setOpen(form);
  };

  const submitNew = async (v: KeyValues) => {
    const created = await add.mutateAsync({ providerId, ...v });
    show(null);
    if (useNow && !created.active) await activate.mutateAsync({ providerId, accountId: created.id });
    onTest(useNow ? undefined : created.id);
  };
  const submitEdit = async (a: AccountView, { key, ...v }: KeyValues) => {
    const saved = await update.mutateAsync({ providerId, accountId: a.id, ...v, ...(key ? { key } : {}) });
    show(null);
    if (key || saved.baseUrl !== a.baseUrl) onTest(saved.active ? undefined : saved.id);
  };

  return (
    <section className="flex flex-col gap-2 border-t pt-3" aria-labelledby={`${id}-title`} data-testid={`accounts-${providerId}`}>
      {dialog}
      <h3 id={`${id}-title`} className="text-sm font-medium">
        {t('keys.listTitle')}
      </h3>
      <p className="text-xs text-muted-foreground">{t('keys.listHint')}</p>
      {!provider.accounts.some((a) => a.active) && <p className="text-sm">{t('keys.noneInUse')}</p>}
      <ul className="flex flex-col divide-y rounded-md border">
        {provider.accounts.map((a) => (
          <li key={a.id} className="px-3 py-2 text-sm" data-testid={`account-row-${a.id}`} data-active={a.active}>
            {open === a.id ? (
              <KeyFields
                providerId={providerId}
                named
                keepKey
                initial={a}
                keyLabel={t('providers.replaceKey')}
                submitLabel={t('common.save')}
                pending={update.isPending}
                error={update.error}
                onSubmit={(v) => submitEdit(a, v)}
                onCancel={() => show(null)}
                testId={{ key: `key-edit-${a.id}`, save: `key-edit-save-${a.id}`, prefix: `key-edit-server-${a.id}` }}
              />
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2 font-medium">
                    {nameOf(a)}
                    {a.active && <Badge variant="success">{t('accounts.inUse')}</Badge>}
                    {a.baseUrl && <Badge variant="secondary">{t('keys.customBadge')}</Badge>}
                    {a.lastTestResult && a.lastTestResult !== 'ok' && (
                      <Badge variant="warning">{t('keys.testFailed')}</Badge>
                    )}
                  </p>
                  <p className="font-mono text-xs break-all text-muted-foreground">
                    {a.maskedKey} → {a.baseUrl ?? hostOf(providerId, null)}
                  </p>
                </div>
                <div className="flex items-center gap-1">
                  {!a.active && (
                    <Button
                      size="sm"
                      disabled={busy}
                      onClick={() => activate.mutate({ providerId, accountId: a.id }, { onSuccess: () => onTest() })}
                      data-testid={`account-use-${a.id}`}
                    >
                      <ArrowLeftRight /> {t('accounts.use')}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    aria-label={`${t('providers.test')}: ${nameOf(a)}`}
                    title={t('providers.test')}
                    onClick={() => onTest(a.active ? undefined : a.id)}
                    data-testid={`account-test-${a.id}`}
                  >
                    <PlugZap />
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={`${t('keys.edit')}: ${nameOf(a)}`}
                    title={t('keys.edit')}
                    onClick={() => show(a.id)}
                    data-testid={`account-edit-${a.id}`}
                  >
                    <Pencil />
                  </Button>
                  {!a.active && (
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
                            title: t('keys.removeTitle', { name: nameOf(a) }),
                            description: t('accounts.removeAccountKey'),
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
              </div>
            )}
          </li>
        ))}
      </ul>
      {error && <FieldError>{message(error)}</FieldError>}
      {open === 'new' ? (
        <div className="rounded-md border p-3">
          <KeyFields
            providerId={providerId}
            named
            keyLabel={t('providers.addKey')}
            submitLabel={t('providers.saveAndTest')}
            pending={add.isPending || activate.isPending}
            error={add.error}
            onSubmit={submitNew}
            onCancel={() => show(null)}
            testId={{
              key: `account-add-key-${providerId}`,
              save: `account-add-save-${providerId}`,
              prefix: `account-add-server-${providerId}`,
            }}
          >
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={useNow} onChange={(e) => setUseNow(e.target.checked)} />
              {t('keys.useNow')}
            </label>
          </KeyFields>
        </div>
      ) : (
        <Button
          variant="outline"
          size="sm"
          className="w-fit"
          onClick={() => show('new')}
          data-testid={`account-add-${providerId}`}
        >
          <Plus /> {t('accounts.addKeyAccount')}
        </Button>
      )}
    </section>
  );
}
