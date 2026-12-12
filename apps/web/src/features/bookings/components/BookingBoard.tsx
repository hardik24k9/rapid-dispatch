import type { BookingPriority, BookingResponse } from '@rapid-dispatch/contracts';
import { useMemo, useState, type MouseEvent, type ReactNode, type Ref } from 'react';

import { Alert } from '../../../components/ui/Alert';
import { Button } from '../../../components/ui/Button';
import { cx } from '../../../components/ui/cx';
import { EmptyState } from '../../../components/ui/EmptyState';
import { ScrollArea } from '../../../components/ui/ScrollArea';
import { SegmentedControl } from '../../../components/ui/SegmentedControl';
import { AmbulanceIcon } from '../../../components/ui/icons';
import { Spinner } from '../../../components/ui/Spinner';
import type { BoardFilters } from '../../../app/use-dashboard-data';
import { sortBookingsForBoard } from '../board-sort';
import {
  BOARD_FILTERS,
  formatCoordinates,
  formatElapsed,
  formatTime,
  PRIORITY_ACCENTS,
  shortReference,
} from '../booking-presentation';
import { PriorityBadge, StatusBadge } from './BookingBadges';

/** Column template for the wide (table-like) layout; the header row and every row share it. */
const WIDE_COLUMNS =
  'xl:grid-cols-[5.5rem_minmax(0,1.5fr)_minmax(0,1.5fr)_minmax(0,1fr)_8rem_5.5rem]';

const PRIORITY_FILTERS: readonly { value: BookingPriority | 'ALL'; label: string }[] = [
  { value: 'ALL', label: 'All' },
  { value: 'CRITICAL', label: 'Critical' },
  { value: 'URGENT', label: 'Urgent' },
  { value: 'NORMAL', label: 'Normal' },
];

/**
 * Which bookings changed since the previous refresh of the same list: new ids and changed
 * `updatedAt` values. Nothing is reported for the first list after loading or a filter change.
 * Derived during render (no timers): a row keeps its highlight class until the next refresh,
 * and the CSS animation plays once when the class is added.
 */
function useChangedBookings(bookings: readonly BookingResponse[] | null): ReadonlySet<string> {
  const [tracked, setTracked] = useState<{
    source: readonly BookingResponse[] | null;
    versions: ReadonlyMap<string, string>;
    changed: ReadonlySet<string>;
  }>({ source: null, versions: new Map(), changed: new Set() });
  if (bookings === tracked.source) {
    return tracked.changed;
  }
  const versions = new Map((bookings ?? []).map((booking) => [booking.id, booking.updatedAt]));
  const changed = new Set<string>();
  if (bookings !== null && tracked.source !== null) {
    for (const booking of bookings) {
      if (tracked.versions.get(booking.id) !== booking.updatedAt) {
        changed.add(booking.id);
      }
    }
  }
  setTracked({ source: bookings, versions, changed });
  return changed;
}

export interface BookingBoardProps {
  bookings: readonly BookingResponse[] | null;
  /** Total matching bookings on the server; may exceed what is shown. */
  total: number | null;
  filters: BoardFilters;
  onFiltersChange: (filters: BoardFilters) => void;
  /** Extra control shown next to the filters, such as "Back to previous view". */
  filterAction?: ReactNode;
  /** The scrolling rows container (wide layout), for saving and restoring its position. */
  scrollRef?: Ref<HTMLDivElement>;
  selectedId: string | null;
  onSelect: (id: string, trigger: HTMLElement) => void;
  error: string | null;
  onRetry: () => void;
  /** Time of the last successful refresh; used for waiting times. */
  now: Date | null;
}

export function BookingBoard({
  bookings,
  total,
  filters,
  onFiltersChange,
  filterAction,
  scrollRef,
  selectedId,
  onSelect,
  error,
  onRetry,
  now,
}: BookingBoardProps) {
  const sorted = useMemo(
    () => (bookings === null ? null : sortBookingsForBoard(bookings)),
    [bookings],
  );
  const changed = useChangedBookings(bookings);
  const filter = filters.status;
  const narrowed = filters.priority !== 'ALL' || (filter === 'ACTIVE' && filters.unassigned);

  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <SegmentedControl
          legend="Show bookings"
          options={BOARD_FILTERS}
          value={filter}
          onChange={(status) => {
            onFiltersChange({ ...filters, status });
          }}
        />
        <SegmentedControl
          legend="Filter by priority"
          options={PRIORITY_FILTERS}
          value={filters.priority}
          onChange={(priority) => {
            onFiltersChange({ ...filters, priority });
          }}
        />
        {filter === 'ACTIVE' ? (
          <label className="inline-flex cursor-pointer items-center gap-2 text-sm font-medium text-fg-muted pointer-coarse:py-2">
            <input
              type="checkbox"
              checked={filters.unassigned}
              onChange={(event) => {
                onFiltersChange({ ...filters, unassigned: event.target.checked });
              }}
              className="h-4 w-4 rounded accent-sky-700 dark:accent-sky-400"
            />
            Unassigned only
          </label>
        ) : null}
        {filterAction}
      </div>

      {error === null ? null : (
        <Alert
          tone="error"
          title="Bookings could not be refreshed"
          className="mt-3"
          action={
            <Button size="sm" onClick={onRetry}>
              Retry
            </Button>
          }
        >
          {error}
          {sorted === null ? null : ' Showing the last bookings received.'}
        </Alert>
      )}

      {sorted === null ? (
        error === null ? (
          <p
            className="mt-3 flex items-center justify-center gap-2 py-10 text-sm text-fg-muted"
            role="status"
          >
            <Spinner /> Loading bookings…
          </p>
        ) : null
      ) : sorted.length === 0 ? (
        <div className="mt-3">
          <EmptyState
            title={
              narrowed
                ? 'No bookings match these filters'
                : filter === 'ACTIVE'
                  ? 'No active bookings'
                  : 'No bookings to show'
            }
            icon={<AmbulanceIcon className="h-5 w-5" />}
          >
            {narrowed ? (
              <>
                <span className="block">Clear the priority or unassigned filter to see more.</span>
                <Button
                  size="sm"
                  className="mt-3"
                  onClick={() => {
                    onFiltersChange({ ...filters, priority: 'ALL', unassigned: false });
                  }}
                >
                  Clear filters
                </Button>
              </>
            ) : filter === 'ACTIVE' ? (
              'New bookings appear here as soon as they are created.'
            ) : (
              'Bookings appear here when they reach this status.'
            )}
          </EmptyState>
        </div>
      ) : (
        <>
          {/* Only the rows scroll (wide layout); the filters stay above and the headings stick. */}
          <div className="mt-3 xl:mt-4">
            <ScrollArea
              ref={scrollRef}
              label="Booking rows"
              maxHeightClassName="lg:max-h-[max(18rem,calc(100dvh-24rem))]"
            >
              {/* Column headings: inside the scroll area (same width as the rows), kept in view. */}
              <div
                aria-hidden="true"
                className={cx(
                  'sticky -top-1 z-10 -mt-1 mb-2 hidden gap-3 border-b border-line bg-surface pt-1 pr-3 pb-2 pl-4 text-xs font-semibold text-fg-subtle xl:grid',
                  WIDE_COLUMNS,
                )}
              >
                <span>Priority</span>
                <span>Booking</span>
                <span>Destination and pickup</span>
                <span>Ambulance</span>
                <span>Status</span>
                <span>Created</span>
              </div>
              <ul
                className="grid gap-2 md:max-lg:grid-cols-2"
                aria-label="Bookings, most urgent first"
              >
                {sorted.map((booking) => (
                  <li key={booking.id}>
                    <BookingRow
                      booking={booking}
                      selected={booking.id === selectedId}
                      changed={changed.has(booking.id)}
                      now={now}
                      onSelect={(event) => {
                        onSelect(booking.id, event.currentTarget);
                      }}
                    />
                  </li>
                ))}
              </ul>
            </ScrollArea>
          </div>
          {total !== null && total > sorted.length ? (
            <p className="mt-3 text-sm text-fg-muted">
              Showing the {sorted.length} most urgent of {total} bookings.
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}

function BookingRow({
  booking,
  selected,
  changed,
  now,
  onSelect,
}: {
  booking: BookingResponse;
  selected: boolean;
  /** New or updated since the previous refresh: briefly tinted. */
  changed: boolean;
  now: Date | null;
  onSelect: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const reference = shortReference(booking.id);
  const elapsed = now === null ? null : formatElapsed(booking.createdAt, now);
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-current={selected ? 'true' : undefined}
      className={cx(
        // Narrow layout: a compact card. Wide layout (xl): one table-like row.
        'relative grid h-full w-full grid-cols-[minmax(0,1fr)_auto] content-start items-start gap-x-3 gap-y-1.5 rounded-md border border-l-4 py-2.5 pr-3 pl-3 text-left',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus',
        'motion-safe:transition-colors',
        'xl:items-center xl:gap-y-0 xl:py-2',
        WIDE_COLUMNS,
        PRIORITY_ACCENTS[booking.priority].stripe,
        selected
          ? 'border-sky-500 bg-sky-50 shadow-sm ring-1 ring-sky-500 dark:border-sky-400 dark:bg-sky-500/10 dark:ring-sky-400'
          : 'border-line bg-surface hover:border-fg-subtle hover:bg-surface-muted hover:shadow-sm',
      )}
    >
      {changed ? (
        // A soft tint that fades out once; purely visual (reduced motion removes it).
        <span
          aria-hidden="true"
          data-changed=""
          className="animate-row-highlight pointer-events-none absolute inset-0 rounded-[inherit]"
        />
      ) : null}
      <span className="col-start-2 row-start-1 justify-self-end xl:col-start-auto xl:row-start-auto xl:justify-self-start">
        <PriorityBadge priority={booking.priority} />
      </span>
      <span className="col-start-1 row-start-1 min-w-0 xl:col-start-auto xl:row-start-auto">
        <span className="block truncate font-semibold text-fg">{booking.patientName}</span>
        <span className="block truncate text-xs text-fg-subtle">
          <span className="font-mono" title={booking.id}>
            #{reference}
          </span>
          {/* On narrow screens the creation time lives here, next to the reference. */}
          <span className="xl:hidden">
            <span aria-hidden="true"> · </span>
            <span className="sr-only">, created </span>
            <time dateTime={booking.createdAt}>{formatTime(booking.createdAt)}</time>
            {elapsed === null ? null : <span> ({elapsed})</span>}
          </span>
        </span>
      </span>
      <span className="col-span-2 min-w-0 text-sm xl:col-span-1">
        <span className="block truncate text-fg">
          <span className="sr-only">Destination: </span>
          {booking.destinationHospital}
        </span>
        <span className="block truncate text-xs text-fg-subtle tabular-nums">
          <span className="sr-only">Pickup: </span>
          <span aria-hidden="true">From </span>
          {formatCoordinates(booking.pickupLatitude, booking.pickupLongitude)}
        </span>
      </span>
      <span className="min-w-0 text-sm">
        <span className="sr-only">Ambulance: </span>
        {booking.ambulance === null ? (
          <span className="text-fg-subtle italic">Not assigned</span>
        ) : (
          <span className="block min-w-0 text-fg">
            <span className="block truncate font-semibold">{booking.ambulance.vehicleNumber}</span>
            <span className="block truncate text-xs text-fg-subtle">
              {booking.ambulance.type}
              {booking.ambulance.callSign === null ? '' : ` · ${booking.ambulance.callSign}`}
            </span>
          </span>
        )}
      </span>
      <span className="self-center justify-self-end xl:justify-self-start">
        <span className="sr-only">Status: </span>
        <StatusBadge status={booking.status} />
      </span>
      <span className="hidden text-xs text-fg-muted tabular-nums xl:block">
        <span className="sr-only">Created </span>
        <time dateTime={booking.createdAt} className="block">
          {formatTime(booking.createdAt)}
        </time>
        {elapsed === null ? null : <span className="block text-fg-subtle">{elapsed}</span>}
      </span>
    </button>
  );
}
