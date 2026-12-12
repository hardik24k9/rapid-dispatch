import { useLayoutEffect, useMemo, useRef, useState } from 'react';

import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { AmbulanceIcon } from '../components/ui/icons';
import { Panel } from '../components/ui/Panel';
import { Stat } from '../components/ui/Stat';
import { summarizeFleet } from '../features/ambulances/fleet';
import { formatTime } from '../features/bookings/booking-presentation';
import { BookingBoard } from '../features/bookings/components/BookingBoard';
import { BookingForm } from '../features/bookings/components/BookingForm';
import {
  DEFAULT_BOARD_FILTERS,
  sameBoardFilters,
  type BoardFilters,
  type DashboardData,
} from './use-dashboard-data';

export const NEW_BOOKING_ID = 'new-booking';

/** What each booking KPI shows on the board when clicked. */
const KPI_FILTERS = {
  active: DEFAULT_BOARD_FILTERS,
  awaiting: { ...DEFAULT_BOARD_FILTERS, unassigned: true },
  critical: { ...DEFAULT_BOARD_FILTERS, priority: 'CRITICAL' },
} as const satisfies Record<string, BoardFilters>;

export interface DispatchViewProps {
  dashboard: DashboardData;
  selectedId: string | null;
  onOpenBooking: (id: string, trigger: HTMLElement | null) => void;
  /** Opens the Fleet view showing available ambulances. */
  onShowAvailableFleet: () => void;
}

/** The default workspace: KPIs, the booking board and the new-booking form side by side. */
export function DispatchView({
  dashboard,
  selectedId,
  onOpenBooking,
  onShowAvailableFleet,
}: DispatchViewProps) {
  const fleetSummary = useMemo(
    () => (dashboard.ambulances === null ? null : summarizeFleet(dashboard.ambulances)),
    [dashboard.ambulances],
  );
  const { counts, countsError, boardFilters, setBoardFilters } = dashboard;
  // Counts that failed to refresh are never shown as current: unavailable before the first
  // success, otherwise marked as the last known values.
  const countsStale = countsError !== null && counts !== null;
  const countNote =
    countsError === null ? undefined : counts === null ? 'Unavailable' : 'Last known value';

  // A KPI shortcut remembers where the dispatcher was, so "Back to previous view" can return.
  const rowsRef = useRef<HTMLDivElement>(null);
  const [previous, setPrevious] = useState<{ filters: BoardFilters; scrollTop: number } | null>(
    null,
  );
  const pendingScrollRef = useRef<number | null>(null);

  const applyShortcut = (filters: BoardFilters): void => {
    if (sameBoardFilters(filters, boardFilters)) {
      return;
    }
    setPrevious({ filters: boardFilters, scrollTop: rowsRef.current?.scrollTop ?? 0 });
    setBoardFilters(filters);
  };

  const goBack = (): void => {
    if (previous === null) {
      return;
    }
    pendingScrollRef.current = previous.scrollTop;
    setBoardFilters(previous.filters);
    setPrevious(null);
  };

  // Restore the saved scroll position once the previous list has loaded again.
  useLayoutEffect(() => {
    if (pendingScrollRef.current !== null && dashboard.bookings !== null) {
      if (rowsRef.current !== null) {
        rowsRef.current.scrollTop = pendingScrollRef.current;
      }
      pendingScrollRef.current = null;
    }
  }, [dashboard.bookings]);

  return (
    <div className="grid gap-4 sm:gap-5">
      {/* Always mounted, so a count failure is announced when it appears. */}
      <div aria-live="polite" className="empty:hidden">
        {countsError === null ? null : (
          <Alert
            tone="warning"
            title={
              counts === null ? 'Booking counts unavailable' : 'Booking counts may be out of date'
            }
            action={
              <Button size="sm" onClick={() => void dashboard.refresh()}>
                Retry
              </Button>
            }
          >
            {countsError}{' '}
            {counts === null || dashboard.countsUpdatedAt === null
              ? 'They will appear once the dispatch API answers.'
              : `Showing the last known values, from ${formatTime(dashboard.countsUpdatedAt)}.`}
          </Alert>
        )}
      </div>
      <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat
          label="Active bookings"
          value={counts?.active}
          note={countNote}
          stale={countsStale}
          onActivate={() => {
            applyShortcut(KPI_FILTERS.active);
          }}
          actionLabel="Show all"
        />
        <Stat
          label="Awaiting assignment"
          value={counts?.awaitingAssignment}
          note={countNote}
          stale={countsStale}
          emphasis={counts !== null && counts.awaitingAssignment > 0 ? 'urgent' : undefined}
          onActivate={() => {
            applyShortcut(KPI_FILTERS.awaiting);
          }}
          actionLabel="Show unassigned"
          current={sameBoardFilters(boardFilters, KPI_FILTERS.awaiting)}
        />
        <Stat
          label="Critical"
          value={counts?.critical}
          note={countNote}
          stale={countsStale}
          emphasis={counts !== null && counts.critical > 0 ? 'critical' : undefined}
          onActivate={() => {
            applyShortcut(KPI_FILTERS.critical);
          }}
          actionLabel="Show critical"
          current={sameBoardFilters(boardFilters, KPI_FILTERS.critical)}
        />
        <Stat
          label="Ambulances available"
          icon={<AmbulanceIcon className="h-3.5 w-3.5" />}
          value={
            fleetSummary === null
              ? undefined
              : { part: fleetSummary.available, whole: fleetSummary.total }
          }
          emphasis={fleetSummary !== null && fleetSummary.available === 0 ? 'critical' : undefined}
          onActivate={onShowAvailableFleet}
          actionLabel="View in Fleet"
        />
      </dl>

      <div className="grid gap-4 sm:gap-5 lg:grid-cols-[minmax(0,1fr)_22rem] xl:grid-cols-[minmax(0,1fr)_24rem]">
        <Panel
          id="bookings"
          title="Booking board"
          titleId="board-title"
          description="Most urgent first: critical, urgent, then normal; oldest first within each."
          className="self-start"
        >
          <BookingBoard
            bookings={dashboard.bookings}
            total={dashboard.bookingTotal}
            filters={boardFilters}
            onFiltersChange={(filters) => {
              setBoardFilters(filters);
            }}
            filterAction={
              previous === null ? undefined : (
                <Button variant="ghost" size="sm" onClick={goBack}>
                  <span aria-hidden="true">←</span> Back to previous view
                </Button>
              )
            }
            scrollRef={rowsRef}
            selectedId={selectedId}
            onSelect={onOpenBooking}
            error={dashboard.bookingsError}
            onRetry={() => void dashboard.refresh()}
            now={dashboard.lastUpdated}
          />
        </Panel>

        <Panel
          id={NEW_BOOKING_ID}
          title="New booking"
          titleId="new-booking-title"
          className="self-start"
        >
          <BookingForm
            onCreated={() => void dashboard.refresh()}
            onView={(id) => {
              onOpenBooking(
                id,
                document.activeElement instanceof HTMLElement ? document.activeElement : null,
              );
            }}
          />
        </Panel>
      </div>
    </div>
  );
}
