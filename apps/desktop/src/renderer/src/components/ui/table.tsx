import type { HTMLAttributes, TdHTMLAttributes, ThHTMLAttributes } from 'react';
import { cn } from '@/lib/utils';

export function Table({ className, ...props }: HTMLAttributes<HTMLTableElement>) {
  return (
    <div className="w-full overflow-x-auto">
      <table className={cn('w-full caption-bottom text-sm', className)} {...props} />
    </div>
  );
}
export const THead = (p: HTMLAttributes<HTMLTableSectionElement>) => (
  <thead {...p} className={cn('[&_tr]:border-b', p.className)} />
);
export const TBody = (p: HTMLAttributes<HTMLTableSectionElement>) => (
  <tbody {...p} className={cn('[&_tr:last-child]:border-0', p.className)} />
);
export const TR = (p: HTMLAttributes<HTMLTableRowElement>) => (
  <tr {...p} className={cn('border-b hover:bg-muted/50', p.className)} />
);
export const TH = (p: ThHTMLAttributes<HTMLTableCellElement>) => (
  <th
    {...p}
    className={cn('h-9 px-3 text-left align-middle text-xs font-medium text-muted-foreground', p.className)}
  />
);
export const TD = (p: TdHTMLAttributes<HTMLTableCellElement>) => (
  <td {...p} className={cn('px-3 py-2 align-middle', p.className)} />
);
