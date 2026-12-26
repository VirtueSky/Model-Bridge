// The API key form: the key, the server it belongs to and, in a list, its name.
// The key goes to the Rust side once and is never sent back.
import { useId, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useErrorMessage } from '@/components/common';
import { Button } from '@/components/ui/button';
import { FieldError, Input, Label } from '@/components/ui/input';
import { useIpcQuery } from '@/lib/hooks';
import { cn } from '@/lib/utils';
import type { ProviderId } from '@shared/domain';

const OFFICIAL_HOST: Partial<Record<ProviderId, string>> = {
  openai: 'api.openai.com',
  anthropic: 'api.anthropic.com',
};

function parse(url: string): URL | null {
  const local = /^(localhost|127\.|\[::1\])/.test(url);
  try {
    return new URL(url.includes('://') ? url : `${local ? 'http' : 'https'}://${url}`);
  } catch {
    return null;
  }
}
/** `llm.example.com:4000`, or the provider's own host. */
export const hostOf = (providerId: ProviderId, url: string | null) =>
  url ? (parse(url)?.host ?? url) : (OFFICIAL_HOST[providerId] ?? '');

/** The provider's own keys have a known prefix; anything else is most likely from a proxy. */
function looksOfficial(providerId: ProviderId, key: string): boolean {
  if (key.length < 4) return true;
  return key.startsWith(providerId === 'anthropic' ? 'sk-ant-' : 'sk-');
}

export interface KeyValues {
  label: string;
  /** Empty: keep the stored key. */
  key: string;
  baseUrl: string | null;
}

export function KeyFields({
  providerId,
  named = false,
  initial,
  keepKey = false,
  keyLabel,
  submitLabel,
  pending,
  error,
  onSubmit,
  onCancel,
  testId,
  children,
}: {
  providerId: ProviderId;
  /** Shows the name field. */
  named?: boolean;
  initial?: { label: string; baseUrl: string | null };
  /** A key is stored: leaving the field empty keeps it. */
  keepKey?: boolean;
  keyLabel: string;
  submitLabel: ReactNode;
  pending: boolean;
  error: unknown;
  onSubmit(values: KeyValues): Promise<unknown>;
  onCancel?: () => void;
  testId: { key: string; save: string; prefix: string };
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const id = useId();
  const message = useErrorMessage();
  const providers = useIpcQuery('providers:list');
  const [label, setLabel] = useState(initial?.label ?? '');
  const [key, setKey] = useState('');
  const [url, setUrl] = useState(initial?.baseUrl ?? '');
  // Follows the kind of key until the user chooses.
  const [chosen, setChosen] = useState<'official' | 'custom' | null>(
    initial ? (initial.baseUrl ? 'custom' : 'official') : null,
  );
  const trimmed = key.trim();
  const guessed = looksOfficial(providerId, trimmed) ? 'official' : 'custom';
  const server = chosen ?? guessed;
  const custom = server === 'custom';
  const address = url.trim();
  const parsed = address ? parse(address) : null;

  const origin = (u: string | null) => (u ? (parse(u)?.origin ?? u) : null);
  const moved = keepKey && origin(custom ? address : null) !== origin(initial?.baseUrl ?? null);
  const needsKey = !keepKey || moved;
  const ready =
    (trimmed ? trimmed.length >= (custom ? 4 : 8) : !needsKey) && (!custom || Boolean(parsed)) && !pending;

  const used = (providers.data ?? []).flatMap((p) => p.accounts.flatMap((a) => (a.baseUrl ? [a.baseUrl] : [])));
  // OpenAI addresses end in /v1, Anthropic ones do not; both forms are accepted.
  const suggestions = [...new Set(used.map((u) => u.replace(/\/v1$/, '')))].filter(
    (u) => u !== address.replace(/\/v1\/?$/, ''),
  );
  const plain = parsed?.protocol === 'http:' && !/^(localhost|127\.|\[::1\])/.test(parsed.hostname);

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!ready) return;
        void onSubmit({ label: label.trim(), key: trimmed, baseUrl: custom ? address : null })
          .then(() => setKey(''))
          .catch(() => undefined);
      }}
    >
      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-key`}>{keyLabel}</Label>
        <Input
          id={`${id}-key`}
          type="password"
          autoComplete="off"
          spellCheck={false}
          autoFocus={named && !keepKey}
          placeholder={
            keepKey && !moved ? t('keys.keepKey') : custom ? t('keys.proxyKey') : providerId === 'openai' ? 'sk-…' : 'sk-ant-…'
          }
          value={key}
          onChange={(e) => setKey(e.target.value)}
          data-testid={testId.key}
        />
        {moved && !trimmed && <p className="text-xs text-muted-foreground">{t('keys.keyAgain')}</p>}
      </div>

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-sm font-medium leading-none">{t('keys.server')}</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {(['official', 'custom'] as const).map((s) => (
            <label
              key={s}
              className={cn(
                'flex cursor-pointer items-start gap-2 rounded-xl border p-3 text-sm has-focus-visible:outline-2 has-focus-visible:outline-ring',
                server === s && 'border-primary bg-primary/5',
              )}
            >
              <input
                type="radio"
                className="mt-0.5"
                name={`${id}-server`}
                checked={server === s}
                onChange={() => setChosen(s)}
                data-testid={`${testId.prefix}-${s}`}
              />
              <span className="min-w-0">
                <span className="block font-medium">{t(`keys.${s}`)}</span>
                <span className="block text-xs break-words text-muted-foreground">
                  {s === 'official' ? OFFICIAL_HOST[providerId] : t('keys.customHint')}
                </span>
              </span>
            </label>
          ))}
        </div>
        {custom && chosen === null && <p className="text-xs text-muted-foreground">{t('keys.guessedCustom')}</p>}
        {!custom && guessed === 'custom' && (
          <p className="text-xs text-muted-foreground">{t('keys.looksCustom')}</p>
        )}
        {!custom && providerId === 'openai' && trimmed.startsWith('sk-ant-') && (
          <p className="text-xs text-destructive">{t('keys.anthropicKey')}</p>
        )}
      </fieldset>

      {custom && (
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${id}-url`}>{t('keys.baseUrl')}</Label>
          <Input
            id={`${id}-url`}
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            maxLength={500}
            placeholder="https://llm.example.com"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            aria-describedby={`${id}-url-help`}
            data-testid={`${testId.prefix}-url`}
          />
          <p id={`${id}-url-help`} className="text-xs text-muted-foreground">
            {t(providerId === 'openai' ? 'keys.urlHelpOpenai' : 'keys.urlHelpAnthropic')}
          </p>
          {suggestions.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <span className="text-muted-foreground">{t('keys.used')}</span>
              {suggestions.map((u) => (
                <button
                  key={u}
                  type="button"
                  className="max-w-full cursor-pointer truncate rounded-full border px-2 py-0.5 font-mono hover:bg-secondary focus-visible:outline-2 focus-visible:outline-ring"
                  onClick={() => setUrl(u)}
                >
                  {u}
                </button>
              ))}
            </div>
          )}
          {plain && <p className="text-xs text-destructive">{t('keys.plainHttp')}</p>}
        </div>
      )}

      {named && (
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${id}-label`}>{t('keys.name')}</Label>
          <Input
            id={`${id}-label`}
            maxLength={60}
            placeholder={custom && parsed ? parsed.host : t('accounts.accountNamePlaceholder')}
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            data-testid={`${testId.prefix}-label`}
          />
        </div>
      )}
      {children}
      <FieldError>{error ? message(error) : null}</FieldError>
      <div className="flex gap-2">
        <Button type="submit" size={named ? 'sm' : undefined} disabled={!ready} data-testid={testId.save}>
          {submitLabel}
        </Button>
        {onCancel && (
          <Button type="button" size="sm" variant="outline" onClick={onCancel}>
            {t('common.cancel')}
          </Button>
        )}
      </div>
    </form>
  );
}
