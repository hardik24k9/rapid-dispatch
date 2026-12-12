import type { BookingResponse, BookingPriority } from '@rapid-dispatch/contracts';
import { useMemo, type MouseEvent } from 'react';

import { Alert } from '../../../components/ui/Alert';
import { Button } from '../../../components/ui/Button';
import { cx } from '../../../components/ui/cx';
import { EmptyState } from '../../../components/ui/EmptyState';
import { Spinner } from '../../../components/ui/Spinner';
import { sortBookingsForBoard } from '../board-sort';
import {
  BOARD_FILTERS,
  formatCoordinates,
  formatElapsed,
  formatTime,
  shortReference,
  type BoardFilter,
} from '../booking-presentation';
import { PriorityBadge, StatusBadge } from './BookingBadges';

const PRIORITY_STRIPES: Record<BookingPriority, string> = {
  CRITICAL: 'border-l-red-600',
  URGENT: 'border-l-amber-500',
  NORMAL: 'border-l-slate-300',
};

export interface BookingBoardProps {
  bookings: readonly BookingResponse[] | null;
  /** Total matching bookings on the server; may exceed what is shown. */
  total: number | null;
  filter: BoardFilter;
  onFilterChange: (filter: BoardFilter) => void;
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
  filter,
  onFilterChange,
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

  return (
    <div>
      <fieldset className="mb-3">
        <legend className="sr-only">Show bookings</legend>
        <div className="inline-flex rounded-md bg-slate-100 p-1 ring-1 ring-slate-200">
          {BOARD_FILTERS.map((option) => (
            <label
              key={option.value}
              className={cx(
                'cursor-pointer rounded px-3 py-1 text-sm font-medium has-focus-visible:outline-2 has-focus-visible:outline-sky-700',
                filter === option.value
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900',
              )}
            >
              <input
                type="radio"
                name="board-filter"
                value={option.value}
                checked={filter === option.value}
                onChange={() => {
                  onFilterChange(option.value);
                }}
                className="sr-only"
              />
              {option.label}
            </label>
          ))}
        </div>
      </fieldset>

      {error === null ? null : (
        <Alert
          tone="error"
          title="Bookings could not be refreshed"
          className="mb-3"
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
          <p className="flex items-center gap-2 py-8 text-sm text-slate-600" role="status">
            <Spinner /> Loading bookings…
          </p>
        ) : null
      ) : sorted.length === 0 ? (
        <EmptyState title={filter === 'ACTIVE' ? 'No active bookings' : 'No bookings to show'}>
          {filter === 'ACTIVE'
            ? 'New bookings appear here as soon as they are created.'
            : 'Bookings appear here when they reach this status.'}
        </EmptyState>
      ) : (
        <>
          <div
            aria-hidden="true"
            className="hidden grid-cols-[6.5rem_minmax(0,1.3fr)_minmax(0,1.6fr)_minmax(0,1fr)_7rem_6rem] gap-3 px-3 pb-2 text-xs font-semibold tracking-wide text-slate-500 uppercase xl:grid"
          >
            <span>Priority</span>
            <span>Booking</span>
            <span>Pickup → destination</span>
            <span>Ambulance</span>
            <span>Status</span>
            <span>Created</span>
          </div>
          <ul className="space-y-2" aria-label="Bookings, most urgent first">
            {sorted.map((booking) => (
              <li key={booking.id}>
                <BookingRow
                  booking={booking}
                  selected={booking.id === selectedId}
                  now={now}
                  onSelect={(event) => {
                    onSelect(booking.id, event.currentTarget);
                  }}
                />
              </li>
            ))}
          </ul>
          {total !== null && total > sorted.length ? (
            <p className="mt-3 text-sm text-slate-600">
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
  now,
  onSelect,
}: {
  booking: BookingResponse;
  selected: boolean;
  now: Date | null;
  onSelect: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const reference = shortReference(booking.id);
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-current={selected ? 'true' : undefined}
      className={cx(
        'grid w-full grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-2 rounded-md border border-l-4 bg-white px-3 py-3 text-left',
        'hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-700',
        'xl:grid-cols-[6.5rem_minmax(0,1.3fr)_minmax(0,1.6fr)_minmax(0,1fr)_7rem_6rem] xl:items-center',
        PRIORITY_STRIPES[booking.priority],
        selected ? 'border-sky-500 bg-sky-50/60 ring-1 ring-sky-500' : 'border-slate-200',
      )}
    >
      <span className="col-start-2 row-start-1 justify-self-end xl:col-start-auto xl:row-start-auto xl:justify-self-start">
        <PriorityBadge priority={booking.priority} />
      </span>
      <span className="col-start-1 row-start-1 min-w-0 xl:col-start-auto xl:row-start-auto">
        <span className="block font-mono text-xs text-slate-500" title={booking.id}>
          #{reference}
        </span>
        <span className="block truncate font-semibold text-slate-900">{booking.patientName}</span>
      </span>
      <span className="col-span-2 min-w-0 text-sm xl:col-span-1">
        <span className="block truncate text-slate-800">
          <span className="sr-only">Pickup: </span>
          {formatCoordinates(booking.pickupLatitude, booking.pickupLongitude)}
        </span>
        <span className="block truncate text-slate-600">
          <span aria-hidden="true">→ </span>
          <span className="sr-only">Destination: </span>
          {booking.destinationHospital}
        </span>
      </span>
      <span className="min-w-0 text-sm">
        <span className="sr-only">Ambulance: </span>
        {booking.ambulance === null ? (
          <span className="text-slate-500">Not assigned</span>
        ) : (
          <span className="block min-w-0 text-slate-800">
            <span className="block truncate font-semibold">{booking.ambulance.vehicleNumber}</span>
            <span className="block truncate text-xs text-slate-500">
              {booking.ambulance.type}
              {booking.ambulance.callSign === null ? '' : ` · ${booking.ambulance.callSign}`}
            </span>
          </span>
        )}
      </span>
      <span className="justify-self-end xl:justify-self-start">
        <span className="sr-only">Status: </span>
        <StatusBadge status={booking.status} />
      </span>
      <span className="col-span-2 text-xs text-slate-600 tabular-nums xl:col-span-1">
        <span className="sr-only">Created </span>
        <time dateTime={booking.createdAt}>{formatTime(booking.createdAt)}</time>
        {now === null ? null : (
          <span className="text-slate-500 xl:block">
            {' '}
            · {formatElapsed(booking.createdAt, now)}
          </span>
        )}
      </span>
    </button>
  );
}
