// Liquid-glass building blocks: water-drop icons and the custom title bar.
import { Activity } from 'lucide-react';
import { createContext, useContext, type ComponentType, type CSSProperties, type ReactNode } from 'react';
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
 * Draggable title bar. The OS draws its window buttons over it, so the content
 * stays inside the free area reported by env(titlebar-area-*).
 */
export function TitleBar({ children }: { children?: ReactNode }) {
  return (
    <header className="app-drag relative z-40 h-12 shrink-0">
      <div className="flex h-full items-center gap-2 pl-[calc(env(titlebar-area-x,0px)+1rem)]">
        <Drop icon={Activity} hue={255} className="size-7" />
        <span className="font-semibold">ModelBridge</span>
      </div>
      {children}
    </header>
  );
}
