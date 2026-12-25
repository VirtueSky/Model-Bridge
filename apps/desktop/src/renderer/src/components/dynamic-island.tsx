// Server status in the title bar, after the iPhone's Dynamic Island: a pill that
// grows into the endpoint and the server controls when clicked.
import { ChevronDown } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CopyButton, ServerStateBadge } from '@/components/common';
import { useServerStatus } from '@/lib/hooks';
import { cn } from '@/lib/utils';
import { ServerControls } from '@/pages/Overview';

export function DynamicIsland() {
  const { t } = useTranslation();
  const status = useServerStatus();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const escape = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  if (!status) return null;
  return (
    // `dark`: the island is black in both themes, so its content uses the dark tokens.
    <div ref={ref} className="island app-no-drag dark absolute top-1.5 left-1/2 -translate-x-1/2 text-sm">
      <button
        type="button"
        aria-expanded={open}
        aria-label={t('server.islandLabel')}
        onClick={() => setOpen(!open)}
        className="flex h-9 w-full min-w-44 items-center justify-between gap-3 rounded-[21px] pr-3 pl-2"
        data-testid="island"
      >
        <ServerStateBadge status={status} />
        <span className="flex items-center gap-1.5 font-mono text-xs text-muted-foreground">
          {status.port ? `:${status.port}` : null}
          <ChevronDown className={cn('size-3.5 transition-transform', open && 'rotate-180')} aria-hidden />
        </span>
      </button>
      {open && (
        <div className="island-details" data-testid="island-details">
          <div className="flex w-84 flex-col gap-3 px-4 pt-2 pb-4">
            {status.endpoint && (
              <div className="flex items-center justify-between gap-2">
                <code className="truncate font-mono text-xs">{status.endpoint}</code>
                <CopyButton text={status.endpoint} />
              </div>
            )}
            {status.error && (
              <p className="text-xs text-destructive">
                {t(`server.errors.${status.error.code}`, { defaultValue: status.error.message })}
              </p>
            )}
            <ServerControls />
          </div>
        </div>
      )}
    </div>
  );
}
