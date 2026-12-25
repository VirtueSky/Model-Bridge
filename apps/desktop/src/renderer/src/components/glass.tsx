// Liquid-glass building blocks: water-drop icons and the custom title bar.
import { Activity, Minus, Square, X } from 'lucide-react';
import { createContext, useContext, type ComponentType, type CSSProperties, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { platform, windowAction } from '@/lib/bridge';
import { cn } from '@/lib/utils';

export interface DropIcon {
  icon: ComponentType<{ className?: string }>;
  /** OKLCH hue of the drop. */
  hue: number;
}

/** Icon inside a water drop. Decorative: the text next to it carries the meaning. */
export function Drop({ icon: Icon, hue, className }: DropIcon & { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn('drop size-8', className)}
      style={{ '--drop': `oklch(0.58 0.16 ${hue})` } as CSSProperties}
    >
      <Icon />
    </span>
  );
}

const PageIconContext = createContext<DropIcon | null>(null);
/** Icon that `PageHeader` shows for the current screen. */
export const PageIcon = PageIconContext.Provider;
export const usePageIcon = () => useContext(PageIconContext);

/**
 * Draggable title bar. macOS draws its window buttons over it; on Windows the
 * page draws them. Only the header itself is a drag region, so everything else
 * in it stays clickable and decoration lets the mouse through.
 */
export function TitleBar({ children }: { children?: ReactNode }) {
  return (
    <header data-tauri-drag-region className="relative z-40 h-12 shrink-0">
      <div
        className={cn(
          'pointer-events-none flex h-full items-center gap-2',
          platform() === 'macos' ? 'pl-22' : 'pl-4',
        )}
      >
        <Drop icon={Activity} hue={255} className="size-7" />
        <span className="font-semibold">ModelBridge</span>
      </div>
      {children}
      {platform() !== 'macos' && <WindowButtons />}
    </header>
  );
}

function WindowButtons() {
  const { t } = useTranslation();
  const button = 'grid h-full w-11.5 place-items-center transition-colors focus-visible:-outline-offset-2 [&_svg]:size-4';
  return (
    <div className="absolute top-0 right-0 flex h-8">
      <button type="button" tabIndex={-1} aria-label={t('window.minimize')} className={cn(button, 'hover:bg-accent')} onClick={() => windowAction('minimize')}>
        <Minus />
      </button>
      <button type="button" tabIndex={-1} aria-label={t('window.maximize')} className={cn(button, 'hover:bg-accent')} onClick={() => windowAction('toggleMaximize')}>
        <Square className="scale-75" />
      </button>
      <button
        type="button"
        tabIndex={-1}
        aria-label={t('window.close')}
        className={cn(button, 'hover:bg-[#c42b1c] hover:text-white')}
        onClick={() => windowAction('close')}
      >
        <X />
      </button>
    </div>
  );
}
