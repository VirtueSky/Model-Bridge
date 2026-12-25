// Account cards for the CLI session providers (claude-cli, codex-cli):
// detection, version, login state, re-check, login terminal, executable path.
import { CheckCircle2, LogIn, RefreshCw, TerminalSquare, XCircle } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AccountSwitcher } from '@/components/account-switcher';
import { ExternalLink, useErrorMessage } from '@/components/common';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { FieldError, Input, Label } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { fmtDateTime } from '@/lib/format';
import { useIpcMutation } from '@/lib/hooks';
import type { CliProviderView } from '@shared/ipc';

export const ACCOUNT_NAMES = {
  'claude-cli': 'Claude (Claude Code)',
  'codex-cli': 'ChatGPT (Codex)',
} as const;

/** Notice shown on every account card (spec: Explain API billing). */
export function SubscriptionNotice() {
  const { t } = useTranslation();
  return (
    <Alert variant="info" data-testid="subscription-notice">
      <p className="font-medium">{t('accounts.subscriptionTitle')}</p>
      <p className="mt-1 text-muted-foreground">{t('accounts.subscriptionBody')}</p>
    </Alert>
  );
}

export function AccountStatusBadge({ p }: { p: CliProviderView }) {
  const { t } = useTranslation();
  if (!p.checkedAt) return <Badge variant="secondary">{t('accounts.notChecked')}</Badge>;
  if (!p.installed)
    return (
      <Badge variant="destructive" data-testid={`account-state-${p.id}`} data-state="not_installed">
        {t('accounts.notInstalled')}
      </Badge>
    );
  const variant = p.authStatus === 'logged_in' ? 'success' : p.authStatus === 'logged_out' ? 'destructive' : 'warning';
  return (
    <Badge variant={variant} data-testid={`account-state-${p.id}`} data-state={p.authStatus}>
      {t(`accounts.auth.${p.authStatus}`)}
    </Badge>
  );
}

function PathForm({ p }: { p: CliProviderView }) {
  const { t } = useTranslation();
  const id = useId();
  const [value, setValue] = useState(p.configuredPath ?? '');
  const setPath = useIpcMutation('cli:setPath', ['cli:list']);
  const message = useErrorMessage();
  return (
    <form
      className="flex flex-col gap-1.5"
      onSubmit={(e) => {
        e.preventDefault();
        setPath.mutate({ providerId: p.id, path: value.trim() || null });
      }}
    >
      <Label htmlFor={`${id}-path`}>{t('accounts.pathLabel')}</Label>
      <div className="flex gap-2">
        <Input
          id={`${id}-path`}
          spellCheck={false}
          placeholder={p.resolvedPath ?? t('accounts.pathPlaceholder')}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          data-testid={`account-path-${p.id}`}
        />
        <Button type="submit" variant="outline" disabled={setPath.isPending} data-testid={`account-path-save-${p.id}`}>
          {value.trim() ? t('accounts.usePath') : t('accounts.usePATH')}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">{t('accounts.pathHelp')}</p>
      <FieldError>{setPath.error ? message(setPath.error) : null}</FieldError>
    </form>
  );
}

/** One account card. `compact` (wizard) hides the path form and the enable switch. */
export function AccountCard({ p, compact = false }: { p: CliProviderView; compact?: boolean }) {
  const { t } = useTranslation();
  const check = useIpcMutation('cli:check', ['cli:list', 'providers:list']);
  const login = useIpcMutation('cli:openLogin');
  const enable = useIpcMutation('providers:setEnabled', ['cli:list']);
  const message = useErrorMessage();
  const [loginOpened, setLoginOpened] = useState(false);
  return (
    <Card data-testid={`account-${p.id}`}>
      <CardHeader className="flex-row items-start justify-between gap-4">
        <div>
          <CardTitle className="flex items-center gap-2">
            {ACCOUNT_NAMES[p.id]} <AccountStatusBadge p={p} />
          </CardTitle>
          <CardDescription className="mt-1">
            {p.installed && p.version ? `${t('accounts.version')} ${p.version}` : null}
            {p.installed && p.resolvedPath ? (
              <span className="ml-2 font-mono text-xs" title={p.resolvedPath}>
                {p.resolvedPath}
              </span>
            ) : null}
          </CardDescription>
        </div>
        {!compact && (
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
        )}
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {p.installed && p.versionSupported === false && (
          <Alert variant="warning" data-testid={`account-version-warning-${p.id}`}>
            {t('accounts.versionUnverified', { range: p.verifiedRange.join(' – ') })}
          </Alert>
        )}
        {p.checkedAt && !p.installed && (
          <Alert variant="warning">
            <p>{t('accounts.notInstalledBody')}</p>
            <p className="mt-1">
              <ExternalLink href={p.installUrl}>{t('accounts.installGuide')}</ExternalLink>
            </p>
          </Alert>
        )}
        {p.installed && p.authStatus !== 'logged_in' && (
          <p className="text-sm text-muted-foreground">
            {t('accounts.loginHint', { command: p.loginCommand })}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={check.isPending}
            onClick={() => check.mutate({ providerId: p.id })}
            data-testid={`account-check-${p.id}`}
          >
            <RefreshCw className={check.isPending ? 'animate-spin' : undefined} />{' '}
            {check.isPending ? t('accounts.checking') : t('accounts.recheck')}
          </Button>
          {p.installed && p.authStatus !== 'logged_in' && (
            <Button
              size="sm"
              disabled={login.isPending}
              onClick={() => login.mutate({ providerId: p.id }, { onSuccess: () => setLoginOpened(true) })}
              data-testid={`account-login-${p.id}`}
            >
              <LogIn /> {t('accounts.login')}
            </Button>
          )}
          {p.installed && <ExternalLink href={p.usageUrl}>{t('accounts.usagePage')}</ExternalLink>}
        </div>
        {loginOpened && (
          <p className="flex items-center gap-1.5 text-sm" role="status" data-testid={`account-login-opened-${p.id}`}>
            <TerminalSquare className="size-4" /> {t('accounts.loginOpened')}
          </p>
        )}
        {login.error && <FieldError>{message(login.error)}</FieldError>}
        {check.error && <FieldError>{message(check.error)}</FieldError>}
        {p.checkedAt && (
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            {p.installed && p.authStatus === 'logged_in' ? (
              <CheckCircle2 className="size-3.5 text-success" />
            ) : (
              <XCircle className="size-3.5" />
            )}
            {t('accounts.checkedAt')}: {fmtDateTime(p.checkedAt)}
          </p>
        )}
        {!compact && p.installed && <AccountSwitcher providerId={p.id} accounts={p.accounts} />}
        {!compact && <PathForm p={p} />}
      </CardContent>
    </Card>
  );
}
