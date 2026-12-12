import { useMemo, useRef, useState } from 'react';

import { Button } from '../components/ui/Button';
import { Panel } from '../components/ui/Panel';
import { Spinner } from '../components/ui/Spinner';
import { FleetPanel } from '../features/ambulances/FleetPanel';
import { summarizeFleet } from '../features/ambulances/fleet';
import {
  BOARD_FILTERS,
  formatTime,
  summarizeBoard,
} from '../features/bookings/booking-presentation';
import { BookingBoard } from '../features/bookings/components/BookingBoard';
import { BookingDetailsPanel } from '../features/bookings/components/BookingDetailsPanel';
import { BookingForm } from '../features/bookings/components/BookingForm';
import { useApiClient } from '../lib/api/api-context';
import { useDashboardData } from './use-dashboard-data';

export function App() {
  const client = useApiClient();
  const dashboard = useDashboardData(client);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);

  const boardSummary = useMemo(
    () =>
      dashboard.bookings === null
        ? null
        : summarizeBoard(dashboard.bookings, dashboard.bookingTotal),
    [dashboard.bookings, dashboard.bookingTotal],
  );
  const fleetSummary = useMemo(
    () => (dashboard.ambulances === null ? null : summarizeFleet(dashboard.ambulances)),
    [dashboard.ambulances],
  );
  // When the list is cut at the page size, these counts cover only the shown bookings.
  const shownNote =
    boardSummary?.truncated === true
      ? `Among the ${String(boardSummary.shown)} shown, not all ${String(boardSummary.total)}`
      : undefined;
  const filterLabel =
    BOARD_FILTERS.find((option) => option.value === dashboard.filter)?.label ?? 'Active';

  const openDetails = (id: string, trigger: HTMLElement | null): void => {
    returnFocusRef.current = trigger;
    setSelectedId(id);
  };

  const closeDetails = (): void => {
    setSelectedId(null);
    const trigger = returnFocusRef.current;
    returnFocusRef.current = null;
    if (trigger?.isConnected === true) {
      trigger.focus();
    }
  };

  return (
    <div className="min-h-screen">
      <a
        href="#bookings"
        className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:rounded focus:bg-white focus:px-3 focus:py-2 focus:text-sm focus:font-semibold focus:outline-2 focus:outline-sky-700"
      >
        Skip to bookings
      </a>

      <header className="bg-slate-900 text-white">
        <div className="mx-auto flex max-w-screen-2xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <span
              aria-hidden="true"
              className="grid h-9 w-9 place-items-center rounded-md bg-red-600 text-lg font-black"
            >
              +
            </span>
            <div>
              <h1 className="text-lg leading-tight font-semibold">RapidDispatch</h1>
              <p className="text-xs text-slate-300">
                Hyderabad ambulance dispatch · demo data only
              </p>
            </div>
          </div>
          <div className="flex items-center gap-3 text-sm">
            <p className="text-slate-300 tabular-nums">
              {dashboard.lastUpdated === null
                ? 'Connecting…'
                : `Updated ${formatTime(dashboard.lastUpdated)}`}
              <span className="sr-only">. The dashboard refreshes every 5 seconds.</span>
            </p>
            <Button
              size="sm"
              variant="secondary"
              aria-busy={dashboard.refreshing}
              onClick={() => void dashboard.refresh()}
            >
              {dashboard.refreshing ? <Spinner /> : null}
              Refresh
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-screen-2xl px-4 py-5 sm:px-6">
        <dl className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Stat
            label={`${filterLabel} bookings`}
            value={boardSummary?.total}
            note={
              boardSummary?.truncated === true
                ? `${String(boardSummary.shown)} most urgent shown`
                : undefined
            }
          />
          <Stat
            label="Awaiting assignment"
            value={boardSummary?.awaitingAssignment}
            note={shownNote}
            emphasis={
              boardSummary !== null && boardSummary.awaitingAssignment > 0 ? 'urgent' : undefined
            }
          />
          <Stat
            label="Critical"
            value={boardSummary?.critical}
            note={shownNote}
            emphasis={boardSummary !== null && boardSummary.critical > 0 ? 'critical' : undefined}
          />
          <Stat
            label="Ambulances available"
            value={
              fleetSummary === null
                ? undefined
                : `${String(fleetSummary.available)} / ${String(fleetSummary.total)}`
            }
          />
        </dl>

        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_24rem]">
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
              filter={dashboard.filter}
              onFilterChange={dashboard.setFilter}
              selectedId={selectedId}
              onSelect={openDetails}
              error={dashboard.bookingsError}
              onRetry={() => void dashboard.refresh()}
              now={dashboard.lastUpdated}
            />
          </Panel>

          <div className="space-y-5">
            <Panel title="New booking" titleId="new-booking-title">
              <BookingForm
                onCreated={() => void dashboard.refresh()}
                onView={(id) => {
                  openDetails(
                    id,
                    document.activeElement instanceof HTMLElement ? document.activeElement : null,
                  );
                }}
              />
            </Panel>
            <Panel title="Fleet" titleId="fleet-title">
              <FleetPanel
                ambulances={dashboard.ambulances}
                error={dashboard.fleetError}
                onRetry={() => void dashboard.refresh()}
              />
            </Panel>
          </div>
        </div>
      </main>

      {selectedId === null ? null : (
        <BookingDetailsPanel
          key={selectedId}
          bookingId={selectedId}
          onClose={closeDetails}
          onChanged={() => void dashboard.refresh()}
        />
      )}
    </div>
  );
}

function Stat({
  label,
  value,
  note,
  emphasis,
}: {
  label: string;
  value: number | string | undefined;
  /** Qualifies the value, for example when it is counted among shown bookings only. */
  note?: string | undefined;
  emphasis?: 'urgent' | 'critical' | undefined;
}) {
  return (
    <div
      className={
        emphasis === 'critical'
          ? 'rounded-lg border border-red-300 bg-red-50 px-4 py-3'
          : emphasis === 'urgent'
            ? 'rounded-lg border border-amber-300 bg-amber-50 px-4 py-3'
            : 'rounded-lg border border-slate-200 bg-white px-4 py-3'
      }
    >
      <dt className="text-xs font-semibold tracking-wide text-slate-600 uppercase">{label}</dt>
      <dd className="mt-1 text-2xl font-semibold text-slate-900 tabular-nums">{value ?? '—'}</dd>
      {note === undefined ? null : <dd className="mt-0.5 text-xs text-slate-600">{note}</dd>}
    </div>
  );
}
