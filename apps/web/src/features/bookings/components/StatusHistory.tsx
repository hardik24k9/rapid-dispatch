import type { BookingStatusHistoryEntry } from '@rapid-dispatch/contracts';

import { formatDateTime } from '../booking-presentation';
import { StatusBadge } from './BookingBadges';

/** Every recorded status change, oldest first, as returned by the API. */
export function StatusHistory({ entries }: { entries: readonly BookingStatusHistoryEntry[] }) {
  if (entries.length === 0) {
    return <p className="text-sm text-slate-600">No status changes recorded.</p>;
  }
  return (
    <ol className="relative space-y-3 border-l border-slate-200 pl-4" aria-label="Status history">
      {entries.map((entry) => (
        <li key={entry.id} className="relative">
          <span
            aria-hidden="true"
            className="absolute top-1.5 -left-[1.3rem] h-2.5 w-2.5 rounded-full border-2 border-white bg-slate-400"
          />
          <div className="flex flex-wrap items-center gap-2">
            {entry.fromStatus === null ? (
              <span className="text-sm text-slate-600">Created as</span>
            ) : (
              <>
                <StatusBadge status={entry.fromStatus} />
                <span aria-hidden="true" className="text-slate-400">
                  →
                </span>
                <span className="sr-only">to</span>
              </>
            )}
            <StatusBadge status={entry.toStatus} />
          </div>
          <time
            dateTime={entry.changedAt}
            className="mt-0.5 block text-xs text-slate-600 tabular-nums"
          >
            {formatDateTime(entry.changedAt)}
          </time>
        </li>
      ))}
    </ol>
  );
}
