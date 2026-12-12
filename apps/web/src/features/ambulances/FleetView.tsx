import type { AmbulanceResponse, BookingResponse } from '@rapid-dispatch/contracts';
import { useId, useMemo } from 'react';

import { Alert } from '../../components/ui/Alert';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { cx } from '../../components/ui/cx';
import { EmptyState } from '../../components/ui/EmptyState';
import { AmbulanceIcon, SearchIcon } from '../../components/ui/icons';
import { Panel } from '../../components/ui/Panel';
import { ScrollArea } from '../../components/ui/ScrollArea';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { Spinner } from '../../components/ui/Spinner';
import { Stat } from '../../components/ui/Stat';
import {
  formatCoordinates,
  PRIORITY_LABELS,
  shortReference,
  STATUS_LABELS,
} from '../bookings/booking-presentation';
import {
  DEFAULT_FLEET_FILTERS,
  filterFleet,
  hasActiveFleetFilters,
  sortFleet,
  summarizeFleet,
  type FleetAvailabilityFilter,
  type FleetFilters,
  type FleetTypeFilter,
} from './fleet';

const TYPE_OPTIONS: readonly { value: FleetTypeFilter; label: string }[] = [
  { value: 'ALL', label: 'All types' },
  { value: 'ALS', label: 'ALS' },
  { value: 'BLS', label: 'BLS' },
];

const AVAILABILITY_OPTIONS: readonly { value: FleetAvailabilityFilter; label: string }[] = [
  { value: 'ALL', label: 'All' },
  { value: 'AVAILABLE', label: 'Available' },
  { value: 'BUSY', label: 'Busy' },
];

export interface FleetViewProps {
  ambulances: readonly AmbulanceResponse[] | null;
  error: string | null;
  onRetry: () => void;
  filters: FleetFilters;
  onFiltersChange: (filters: FleetFilters) => void;
  /**
   * Active bookings by assigned ambulance id, for the "on booking" context. Null while unknown;
   * a busy vehicle missing from the map is shown as busy without booking details.
   */
  assignments: ReadonlyMap<string, BookingResponse> | null;
  onOpenBooking: (id: string, trigger: HTMLElement) => void;
}

/** The whole fleet: availability summary, search and filters, and a compact vehicle list. */
export function FleetView({
  ambulances,
  error,
  onRetry,
  filters,
  onFiltersChange,
  assignments,
  onOpenBooking,
}: FleetViewProps) {
  const searchId = useId();
  const sorted = useMemo(() => (ambulances === null ? null : sortFleet(ambulances)), [ambulances]);
  const summary = useMemo(
    () => (ambulances === null ? null : summarizeFleet(ambulances)),
    [ambulances],
  );
  const shown = useMemo(
    () => (sorted === null ? null : filterFleet(sorted, filters)),
    [sorted, filters],
  );
  const filtered = hasActiveFleetFilters(filters);
  const update = (patch: Partial<FleetFilters>): void => {
    onFiltersChange({ ...filters, ...patch });
  };
  const reset = (): void => {
    onFiltersChange(DEFAULT_FLEET_FILTERS);
  };

  return (
    <div className="grid gap-4 sm:gap-5">
      <dl className="grid grid-cols-3 gap-3">
        <Stat label="Total ambulances" value={summary?.total} />
        <Stat
          label="Available"
          value={summary?.available}
          emphasis={summary === null ? undefined : summary.available === 0 ? 'critical' : 'success'}
        />
        <Stat
          label="Busy"
          value={summary?.busy}
          emphasis={summary !== null && summary.busy > 0 ? 'urgent' : undefined}
        />
      </dl>

      <Panel
        id="fleet"
        title="Fleet"
        titleId="fleet-title"
        description="Available vehicles first, ALS before BLS. Search and filters combine."
        className="self-start"
      >
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-0 flex-1 basis-56">
            <label htmlFor={searchId} className="block text-sm font-medium text-fg">
              Search vehicles
            </label>
            <div className="relative mt-1">
              <SearchIcon className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-fg-subtle" />
              <input
                id={searchId}
                type="search"
                value={filters.query}
                placeholder="Registration or call sign"
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => {
                  update({ query: event.target.value });
                }}
                className={cx(
                  'block h-10 w-full rounded-md border border-field-line bg-field pr-3 pl-9 text-base text-fg shadow-xs placeholder:text-fg-subtle sm:text-sm',
                  'hover:border-fg-subtle focus:border-focus focus:outline-2 focus:outline-offset-0 focus:outline-focus pointer-coarse:h-11',
                )}
              />
            </div>
          </div>
          <SegmentedControl
            legend="Ambulance type"
            options={TYPE_OPTIONS}
            value={filters.type}
            onChange={(type) => {
              update({ type });
            }}
          />
          <SegmentedControl
            legend="Availability"
            options={AVAILABILITY_OPTIONS}
            value={filters.availability}
            onChange={(availability) => {
              update({ availability });
            }}
          />
          <Button variant="ghost" size="sm" disabled={!filtered} onClick={reset}>
            Show all
          </Button>
        </div>

        {summary === null ? null : (
          <p className="mt-3 text-sm text-fg-muted" aria-live="polite">
            {filtered
              ? `Showing ${String(shown?.length ?? 0)} of ${String(summary.total)} ambulances`
              : `${String(summary.total)} ambulances`}
          </p>
        )}

        {error === null ? null : (
          <Alert
            tone="error"
            title="Fleet could not be refreshed"
            className="mt-3"
            action={
              <Button size="sm" onClick={onRetry}>
                Retry
              </Button>
            }
          >
            {error}
            {sorted === null ? null : ' Showing the last fleet status received.'}
          </Alert>
        )}

        <div className="mt-3">
          {shown === null ? (
            error === null ? (
              <p
                role="status"
                className="flex items-center justify-center gap-2 py-10 text-sm text-fg-muted"
              >
                <Spinner /> Loading fleet…
              </p>
            ) : null
          ) : sorted?.length === 0 ? (
            <EmptyState
              title="No ambulances registered"
              icon={<AmbulanceIcon className="h-5 w-5" />}
            >
              Seed the database to add demo vehicles.
            </EmptyState>
          ) : shown.length === 0 ? (
            <EmptyState title="No ambulances match" icon={<SearchIcon className="h-5 w-5" />}>
              <span className="block">Try another search or filter.</span>
              <Button size="sm" className="mt-3" onClick={reset}>
                Show all ambulances
              </Button>
            </EmptyState>
          ) : (
            <ScrollArea
              label="Ambulance rows"
              maxHeightClassName="lg:max-h-[max(18rem,calc(100dvh-27rem))]"
            >
              <ul
                className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3 min-[112.5rem]:grid-cols-4"
                aria-label="Ambulances"
              >
                {shown.map((ambulance) => (
                  <AmbulanceCard
                    key={ambulance.id}
                    ambulance={ambulance}
                    booking={assignments?.get(ambulance.id) ?? null}
                    onOpenBooking={onOpenBooking}
                  />
                ))}
              </ul>
            </ScrollArea>
          )}
        </div>
      </Panel>
    </div>
  );
}

function AmbulanceCard({
  ambulance,
  booking,
  onOpenBooking,
}: {
  ambulance: AmbulanceResponse;
  booking: BookingResponse | null;
  onOpenBooking: (id: string, trigger: HTMLElement) => void;
}) {
  const available = ambulance.status === 'AVAILABLE';
  return (
    <li
      className={cx(
        'flex min-w-0 flex-col gap-1.5 rounded-md border border-l-4 border-line px-3 py-2.5',
        available ? 'border-l-emerald-600 bg-surface' : 'border-l-amber-500 bg-surface-muted',
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="text-sm font-semibold text-fg">{ambulance.vehicleNumber}</span>
          <Badge tone={ambulance.type === 'ALS' ? 'info' : 'neutral'}>{ambulance.type}</Badge>
        </p>
        <Badge tone={available ? 'success' : 'urgent'} shape="pill">
          {available ? 'Available' : 'Busy'}
        </Badge>
      </div>
      <p className="truncate text-xs text-fg-muted">
        <span className="sr-only">Call sign: </span>
        {ambulance.callSign ?? 'No call sign'}
        <span aria-hidden="true"> · </span>
        <span className="sr-only">, location: </span>
        <span className="tabular-nums">
          {formatCoordinates(ambulance.latitude, ambulance.longitude)}
        </span>
      </p>
      {booking === null ? (
        <p className="text-xs text-fg-subtle">
          {available ? 'Ready for dispatch' : 'On an active booking'}
        </p>
      ) : (
        <button
          type="button"
          onClick={(event) => {
            onOpenBooking(booking.id, event.currentTarget);
          }}
          className={cx(
            '-mx-1 truncate rounded px-1 text-left text-xs font-medium text-sky-700 hover:underline dark:text-sky-300',
            'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus',
          )}
        >
          <span className="font-mono">Booking #{shortReference(booking.id)}</span>
          <span aria-hidden="true"> · </span>
          <span className="sr-only">, </span>
          {PRIORITY_LABELS[booking.priority]} · {STATUS_LABELS[booking.status]}
        </button>
      )}
    </li>
  );
}
