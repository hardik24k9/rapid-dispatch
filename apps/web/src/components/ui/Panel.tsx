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
      className={cx(
        'scroll-mt-32 md:scroll-mt-20 min-w-0 rounded-lg border border-line bg-surface shadow-sm lg:min-h-0',
        className,
      )}
    >
      <header className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2 border-b border-line px-4 py-3">
        <div className="min-w-0">
          <h2 id={titleId} className="text-base leading-6 font-semibold text-fg">
            {title}
          </h2>
          {description === undefined ? null : (
            <p className="mt-0.5 text-sm text-fg-muted">{description}</p>
          )}
        </div>
        {actions === undefined ? null : (
          <div className="flex flex-wrap items-center gap-2">{actions}</div>
        )}
      </header>
      <div className="min-h-0 p-4">{children}</div>
    </section>
  );
}
