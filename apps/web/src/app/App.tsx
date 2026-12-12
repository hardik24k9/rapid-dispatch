import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

import { Button } from '../components/ui/Button';
import { cx } from '../components/ui/cx';
import {
  AmbulanceIcon,
  BrandMark,
  DispatchIcon,
  MoonIcon,
  PlusIcon,
  RefreshIcon,
  SunIcon,
} from '../components/ui/icons';
import { Spinner } from '../components/ui/Spinner';
import { DEFAULT_FLEET_FILTERS, type FleetFilters } from '../features/ambulances/fleet';
import { FleetView } from '../features/ambulances/FleetView';
import { formatTime } from '../features/bookings/booking-presentation';
import { BookingDetailsPanel } from '../features/bookings/components/BookingDetailsPanel';
import { useTheme } from '../hooks/use-theme';
import { useApiClient } from '../lib/api/api-context';
import { DispatchView, NEW_BOOKING_ID } from './DispatchView';
import { useDashboardData } from './use-dashboard-data';
import { useFleetAssignments } from './use-fleet-assignments';
import { ViewVisibilityContext } from './view-visibility';

export type View = 'dispatch' | 'fleet';

const VIEWS: readonly { id: View; label: string; icon: ReactNode }[] = [
  { id: 'dispatch', label: 'Dispatch', icon: <DispatchIcon /> },
  { id: 'fleet', label: 'Fleet', icon: <AmbulanceIcon /> },
];

const tabId = (view: View): string => `view-tab-${view}`;

function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}
const panelId = (view: View): string => `view-panel-${view}`;

export function App() {
  const client = useApiClient();
  const dashboard = useDashboardData(client);
  const { theme, toggleTheme } = useTheme();
  const [view, setView] = useState<View>('dispatch');
  const [fleetFilters, setFleetFilters] = useState<FleetFilters>(DEFAULT_FLEET_FILTERS);
  // The booking whose details are open, and the row marked on the board. The mark stays after
  // the details close, so the dispatcher keeps their place in the list.
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [markedId, setMarkedId] = useState<string | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const tabRefs = useRef(new Map<View, HTMLButtonElement>());
  const panelRefs = useRef(new Map<View, HTMLDivElement>());
  // Page scroll position per view, so switching back returns to the same place.
  const pageScrollRef = useRef(new Map<View, number>());

  // Busy ambulances link to their booking. The board's list is reused when it holds every
  // active booking; otherwise the Fleet view polls the active list itself, only while shown.
  const boardHasAllActive =
    dashboard.boardFilters.status === 'ACTIVE' &&
    dashboard.boardFilters.priority === 'ALL' &&
    !dashboard.boardFilters.unassigned &&
    dashboard.bookings !== null &&
    (dashboard.bookingTotal ?? 0) <= dashboard.bookings.length;
  const assignments = useFleetAssignments(
    client,
    view === 'fleet',
    boardHasAllActive ? dashboard.bookings : null,
  );

  const switchView = (next: View): void => {
    if (next === view) {
      return;
    }
    pageScrollRef.current.set(view, window.scrollY);
    setView(next);
  };

  useLayoutEffect(() => {
    if (typeof window.scrollTo === 'function') {
      window.scrollTo({ top: pageScrollRef.current.get(view) ?? 0 });
    }
  }, [view]);

  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    const index = VIEWS.findIndex((item) => item.id === view);
    const target =
      event.key === 'ArrowRight'
        ? VIEWS[(index + 1) % VIEWS.length]
        : event.key === 'ArrowLeft'
          ? VIEWS[(index - 1 + VIEWS.length) % VIEWS.length]
          : event.key === 'Home'
            ? VIEWS[0]
            : event.key === 'End'
              ? VIEWS[VIEWS.length - 1]
              : undefined;
    if (target !== undefined) {
      event.preventDefault();
      switchView(target.id);
      tabRefs.current.get(target.id)?.focus();
    }
  };

  const showAvailableFleet = (): void => {
    setFleetFilters({ ...DEFAULT_FLEET_FILTERS, availability: 'AVAILABLE' });
    switchView('fleet');
    // Take keyboard and screen-reader users to the view they just opened.
    requestAnimationFrame(() => {
      panelRefs.current.get('fleet')?.focus({ preventScroll: true });
    });
  };

  /**
   * Takes the dispatcher to the new-booking form from anywhere and puts the cursor in its first
   * field. Whatever was already typed is kept (the form stays mounted).
   */
  const openNewBooking = (): void => {
    switchView('dispatch');
    requestAnimationFrame(() => {
      const form = document.getElementById(NEW_BOOKING_ID);
      if (typeof form?.scrollIntoView === 'function') {
        form.scrollIntoView({
          block: 'start',
          behavior: prefersReducedMotion() ? 'auto' : 'smooth',
        });
      }
      form?.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true });
    });
  };

  const openDetails = (id: string, trigger: HTMLElement | null): void => {
    returnFocusRef.current = trigger;
    setSelectedId(id);
    setMarkedId(id);
  };

  const closeDetails = (): void => {
    setSelectedId(null);
    const trigger = returnFocusRef.current;
    returnFocusRef.current = null;
    if (trigger?.isConnected === true) {
      trigger.focus();
    }
  };

  const connectionProblem =
    dashboard.bookingsError !== null ||
    dashboard.fleetError !== null ||
    dashboard.countsError !== null;

  return (
    <div className="min-h-screen">
      <a
        href={view === 'dispatch' ? '#bookings' : '#fleet'}
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded focus:bg-surface focus:px-3 focus:py-2 focus:text-sm focus:font-semibold focus:text-fg focus:outline-2 focus:outline-focus"
      >
        Skip to {view === 'dispatch' ? 'bookings' : 'fleet'}
      </a>

      <header className="sticky top-0 z-30 border-b border-slate-800 bg-slate-900 text-white shadow-sm dark:border-white/10 dark:bg-[#080d1a]">
        <div className="mx-auto flex max-w-screen-2xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-2.5 sm:px-6 min-[112.5rem]:max-w-[120rem]">
          <div className="flex min-w-0 items-center gap-3">
            <BrandMark className="h-8 w-8" />
            <div className="min-w-0">
              <h1 className="text-base leading-tight font-semibold tracking-tight sm:text-lg">
                RapidDispatch
              </h1>
              <p className="hidden truncate text-xs text-slate-300 sm:block">
                Ambulance dispatch · demo data only
              </p>
            </div>
          </div>

          <div
            role="tablist"
            aria-label="Views"
            className="order-last flex w-full gap-1 rounded-lg bg-white/5 p-1 ring-1 ring-white/10 md:order-none md:w-auto"
          >
            {VIEWS.map((item) => {
              const active = item.id === view;
              return (
                <button
                  key={item.id}
                  ref={(element) => {
                    if (element === null) {
                      tabRefs.current.delete(item.id);
                    } else {
                      tabRefs.current.set(item.id, element);
                    }
                  }}
                  id={tabId(item.id)}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  aria-controls={panelId(item.id)}
                  tabIndex={active ? 0 : -1}
                  onClick={() => {
                    switchView(item.id);
                  }}
                  onKeyDown={onTabKeyDown}
                  className={cx(
                    'inline-flex flex-1 items-center justify-center gap-2 rounded-md px-4 py-1.5 text-sm font-semibold md:flex-none pointer-coarse:py-2.5',
                    'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-sky-300',
                    'motion-safe:transition-colors',
                    active
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-300 hover:bg-white/10 hover:text-white',
                  )}
                >
                  {item.icon}
                  {item.label}
                </button>
              );
            })}
          </div>

          <div className="ml-auto flex items-center gap-2 text-sm">
            <ConnectionStatus lastUpdated={dashboard.lastUpdated} problem={connectionProblem} />
            {/* Quick create: shown wherever the form is not already on screen. */}
            <Button
              variant="primary"
              size="sm"
              onClick={openNewBooking}
              className={view === 'dispatch' ? 'lg:hidden' : undefined}
            >
              <PlusIcon />
              <span className="max-sm:sr-only">New booking</span>
            </Button>
            <button
              type="button"
              aria-pressed={theme === 'dark'}
              aria-label="Dark theme"
              title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              onClick={toggleTheme}
              className={cx(
                'grid h-8 w-8 place-items-center rounded-md text-slate-200 ring-1 ring-white/15 hover:bg-white/10 hover:text-white pointer-coarse:h-10 pointer-coarse:w-10',
                'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-300',
              )}
            >
              {theme === 'dark' ? <MoonIcon /> : <SunIcon />}
            </button>
            <Button
              size="sm"
              variant="secondary"
              aria-busy={dashboard.refreshing}
              onClick={() => void dashboard.refresh()}
              className="dark:bg-white/10 dark:text-white dark:ring-white/15 dark:hover:bg-white/15"
            >
              {dashboard.refreshing ? <Spinner /> : <RefreshIcon />}
              <span className="max-sm:sr-only">Refresh</span>
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-screen-2xl px-4 py-4 sm:px-6 sm:py-5 min-[112.5rem]:max-w-[120rem]">
        {VIEWS.map((item) => {
          const active = item.id === view;
          return (
            <ViewVisibilityContext.Provider key={item.id} value={active}>
              <div
                ref={(element) => {
                  if (element === null) {
                    panelRefs.current.delete(item.id);
                  } else {
                    panelRefs.current.set(item.id, element);
                  }
                }}
                id={panelId(item.id)}
                role="tabpanel"
                aria-labelledby={tabId(item.id)}
                tabIndex={-1}
                hidden={!active}
                // Both views stay mounted (state and data survive switching); the fade re-runs
                // whenever a view is shown again.
                className="animate-view-in focus:outline-none"
              >
                {item.id === 'dispatch' ? (
                  <DispatchView
                    dashboard={dashboard}
                    selectedId={markedId}
                    onOpenBooking={openDetails}
                    onShowAvailableFleet={showAvailableFleet}
                  />
                ) : (
                  <FleetView
                    ambulances={dashboard.ambulances}
                    error={dashboard.fleetError}
                    onRetry={() => void dashboard.refresh()}
                    filters={fleetFilters}
                    onFiltersChange={setFleetFilters}
                    assignments={assignments}
                    onOpenBooking={openDetails}
                  />
                )}
              </div>
            </ViewVisibilityContext.Provider>
          );
        })}
      </main>

      {selectedId === null ? null : (
        <BookingDetailsPanel
          key={selectedId}
          bookingId={selectedId}
          onClose={closeDetails}
          onChanged={() => void dashboard.refresh()}
          ambulances={dashboard.ambulances}
        />
      )}
    </div>
  );
}

/** Data freshness in the navbar. The views' own alerts announce errors; this is visual. */
function ConnectionStatus({
  lastUpdated,
  problem,
}: {
  lastUpdated: Date | null;
  problem: boolean;
}) {
  const state = lastUpdated === null ? 'connecting' : problem ? 'problem' : 'live';
  return (
    <p className="flex items-center gap-2 text-slate-300 tabular-nums">
      <span
        aria-hidden="true"
        className={cx(
          'h-2 w-2 shrink-0 rounded-full',
          state === 'live'
            ? 'bg-emerald-400'
            : state === 'problem'
              ? 'bg-amber-400'
              : 'bg-slate-500',
        )}
      />
      <span className="max-sm:sr-only">
        {lastUpdated === null
          ? 'Connecting…'
          : `${problem ? 'Last update' : 'Updated'} ${formatTime(lastUpdated)}`}
      </span>
      <span className="sr-only">. The dashboard refreshes every 5 seconds.</span>
    </p>
  );
}
