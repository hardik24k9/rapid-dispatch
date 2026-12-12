import type { ReactNode } from 'react';

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="rounded-md border border-dashed border-slate-300 px-4 py-8 text-center">
      <p className="font-semibold text-slate-800">{title}</p>
      {children === undefined ? null : <p className="mt-1 text-sm text-slate-600">{children}</p>}
    </div>
  );
}
