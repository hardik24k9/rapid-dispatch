import type { ReactNode } from 'react';

export function EmptyState({
  title,
  icon,
  children,
}: {
  title: string;
  icon?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center rounded-md border border-dashed border-line-strong bg-surface-muted px-4 py-10 text-center">
      {icon === undefined ? null : (
        <span className="mb-3 grid h-10 w-10 place-items-center rounded-full bg-surface text-fg-subtle ring-1 ring-line">
          {icon}
        </span>
      )}
      <p className="font-semibold text-fg">{title}</p>
      {children === undefined ? null : (
        <p className="mt-1 max-w-sm text-sm text-fg-muted">{children}</p>
      )}
    </div>
  );
}
