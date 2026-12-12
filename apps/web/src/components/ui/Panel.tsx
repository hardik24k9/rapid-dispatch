import type { ReactNode } from 'react';

import { cx } from './cx';

export function Panel({
  id,
  title,
  titleId,
  description,
  actions,
  children,
  className,
}: {
  id?: string;
  title: string;
  titleId: string;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      id={id}
      aria-labelledby={titleId}
      className={cx('rounded-lg border border-slate-200 bg-white shadow-sm', className)}
    >
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 px-4 py-3">
        <div className="min-w-0">
          <h2 id={titleId} className="text-base font-semibold text-slate-900">
            {title}
          </h2>
          {description === undefined ? null : (
            <p className="mt-0.5 text-sm text-slate-600">{description}</p>
          )}
        </div>
        {actions === undefined ? null : <div className="flex items-center gap-2">{actions}</div>}
      </header>
      <div className="p-4">{children}</div>
    </section>
  );
}
