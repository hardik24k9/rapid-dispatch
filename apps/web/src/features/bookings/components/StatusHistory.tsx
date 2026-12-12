import type { BookingStatusHistoryEntry } from '@rapid-dispatch/contracts';

import { formatDateTime, STATUS_LABELS } from '../booking-presentation';
import { StatusBadge } from './BookingBadges';

/** Every recorded status change, oldest first, as returned by the API. */
export function StatusHistory({ entries }: { entries: readonly BookingStatusHistoryEntry[] }) {
  if (entries.length === 0) {
    return <p className="text-sm text-fg-muted">No status changes recorded.</p>;
  }
  const lastIndex = entries.length - 1;
  return (
    <ol className="space-y-0" aria-label="Status history">
      {entries.map((entry, index) => (
        <li key={entry.id} className="relative flex gap-3 pb-4 last:pb-0">
          {/* Timeline rail and marker; the latest entry is filled. */}
          {index === lastIndex ? null : (
            <span
              aria-hidden="true"
              className="absolute top-4 bottom-0 left-[0.3125rem] w-px bg-surface-strong"
            />
          )}
          <span
            aria-hidden="true"
            className={
              index === lastIndex
                ? 'relative mt-1.5 h-2.75 w-2.75 shrink-0 rounded-full bg-sky-700 ring-4 ring-sky-100 dark:bg-sky-400 dark:ring-sky-400/20'
                : 'relative mt-1.5 h-2.75 w-2.75 shrink-0 rounded-full border-2 border-line-strong bg-surface'
            }
          />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-fg-muted">
              {entry.fromStatus === null ? (
                <span>Created as</span>
              ) : (
                <>
                  <span>{STATUS_LABELS[entry.fromStatus]}</span>
                  <span aria-hidden="true" className="text-fg-subtle">
                    →
                  </span>
                  <span className="sr-only">to</span>
                </>
              )}
              <StatusBadge status={entry.toStatus} />
            </div>
            <time
              dateTime={entry.changedAt}
              className="mt-0.5 block text-xs text-fg-muted tabular-nums"
            >
              {formatDateTime(entry.changedAt)}
            </time>
          </div>
        </li>
      ))}
    </ol>
  );
}
