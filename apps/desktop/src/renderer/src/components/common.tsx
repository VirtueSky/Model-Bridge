import { AlertTriangle, Check, Copy, Inbox, Loader2, RefreshCw } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Drop, usePageIcon } from '@/components/glass';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { IpcError } from '@/lib/ipc';
import type { ServerStatusView } from '@shared/ipc';

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  const icon = usePageIcon();
  return (
    <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
      <div className="flex min-w-0 items-start gap-3">
        {icon && <Drop {...icon} className="size-11" />}
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
          {description && <p className="mt-1 max-w-3xl text-sm text-muted-foreground">{description}</p>}
        </div>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function LoadingState({ label }: { label?: string }) {
  const { t } = useTranslation();
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex items-center gap-2 py-10 text-sm text-muted-foreground"
    >
      <Loader2 className="size-4 animate-spin" /> {label ?? t('common.loading')}
    </div>
  );
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed px-6 py-10 text-center">
      <Drop icon={Inbox} hue={235} className="size-10" />
      <p className="font-medium">{title}</p>
      {children && <div className="max-w-md text-sm text-muted-foreground">{children}</div>}
    </div>
  );
}

/** Translated, user-facing message for an IPC error (falls back to the main-process text). */
export function useErrorMessage() {
  const { t, i18n } = useTranslation();
  return (err: unknown): string => {
    if (err instanceof IpcError) {
      const key = `errors.${err.code}`;
      return i18n.exists(key)
        ? `${t(key)}${err.message && !['INVALID_INPUT', 'INTERNAL_ERROR'].includes(err.code) ? ` (${err.message})` : ''}`
        : err.message;
    }
    return err instanceof Error ? err.message : String(err);
  };
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const { t } = useTranslation();
  const message = useErrorMessage();
  return (
    <Alert variant="destructive" className="flex items-start gap-3">
      <AlertTriangle className="mt-0.5 shrink-0" aria-hidden />
      <div className="flex-1">
        <p className="font-medium">{t('common.errorTitle')}</p>
        <p className="mt-1 text-sm">{message(error)}</p>
      </div>
      {onRetry && (
        <Button size="sm" variant="outline" onClick={onRetry}>
          <RefreshCw /> {t('common.retry')}
        </Button>
      )}
    </Alert>
  );
}

/** Renders loading / error / empty / content for a query. */
export function QueryView<T>({
  query,
  empty,
  isEmpty,
  children,
}: {
  query: { data: T | undefined; isLoading: boolean; error: unknown; refetch: () => unknown };
  empty?: ReactNode;
  isEmpty?: (d: T) => boolean;
  children: (data: T) => ReactNode;
}) {
  if (query.isLoading) return <LoadingState />;
  if (query.error) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  if (query.data === undefined) return null;
  if (empty && isEmpty?.(query.data)) return <>{empty}</>;
  return <>{children(query.data)}</>;
}

export interface ConfirmOptions {
  title: string;
  description: ReactNode;
  confirmLabel: string;
  destructive?: boolean;
}

/** Imperative confirm dialog: `const [confirm, dialog] = useConfirm(); if (await confirm({...}))`. */
export function useConfirm(): [(o: ConfirmOptions) => Promise<boolean>, ReactNode] {
  const { t } = useTranslation();
  const [state, setState] = useState<(ConfirmOptions & { resolve: (v: boolean) => void }) | null>(null);
  const close = (v: boolean) => {
    state?.resolve(v);
    setState(null);
  };
  const dialog = (
    <Dialog open={state !== null} onOpenChange={(o) => !o && close(false)}>
      {state && (
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{state.title}</DialogTitle>
            <DialogDescription asChild>
              <div>{state.description}</div>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => close(false)}>
              {t('common.cancel')}
            </Button>
            <Button
              variant={state.destructive ? 'destructive' : 'default'}
              onClick={() => close(true)}
              autoFocus
            >
              {state.confirmLabel}
            </Button>
          </DialogFooter>
        </DialogContent>
      )}
    </Dialog>
  );
  return [(o) => new Promise<boolean>((resolve) => setState({ ...o, resolve })), dialog];
}

export function CopyButton({ text, label }: { text: string; label?: string }) {
  const { t } = useTranslation();
  const [done, setDone] = useState(false);
  return (
    <Button
      size="sm"
      variant="outline"
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        });
      }}
    >
      {done ? <Check /> : <Copy />} {done ? t('common.copied') : (label ?? t('common.copy'))}
    </Button>
  );
}

export function ServerStateBadge({ status }: { status: ServerStatusView | undefined }) {
  const { t } = useTranslation();
  if (!status) return null;
  const variant =
    status.state === 'running'
      ? 'success'
      : status.state === 'error'
        ? 'destructive'
        : status.state === 'stopped'
          ? 'secondary'
          : 'warning';
  return (
    <Badge variant={variant} data-testid="server-state">
      <span className="size-1.5 rounded-full bg-current" aria-hidden />
      {t(`server.state.${status.state}`)}
      {status.owner === 'external' && status.state === 'running' ? ` · ${t('server.fromTerminal')}` : ''}
    </Badge>
  );
}

/** Explains API billing (spec: Explain API billing). */
export function BillingNotice() {
  const { t } = useTranslation();
  return (
    <Alert variant="info" data-testid="billing-notice">
      <p className="font-medium">{t('providers.billingTitle')}</p>
      <p className="mt-1 text-muted-foreground">{t('providers.billingBody')}</p>
    </Alert>
  );
}

export function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <button
      type="button"
      className="text-primary underline-offset-4 hover:underline"
      onClick={() => void window.modelbridge.invoke('shell:openExternal', { url: href })}
    >
      {children}
    </button>
  );
}
