import type {
  AmbulanceResponse,
  BookingPriority,
  BookingResponse,
} from '@rapid-dispatch/contracts';
import { useCallback, useRef, useState } from 'react';

import { BOARD_PAGE_SIZE, type BoardFilter } from '../features/bookings/booking-presentation';
import { usePolling } from '../hooks/use-polling';
import type { ApiClient, BookingListQuery } from '../lib/api/api-client';
import { describeApiError, isAbortedRequest } from '../lib/api/errors';

/** What the booking board shows. All filtering happens on the server. */
export interface BoardFilters {
  /** Active, Completed or Cancelled (the status tabs). */
  status: BoardFilter;
  priority: BookingPriority | 'ALL';
  /** Active bookings without an ambulance (status REQUESTED) only. Ignored outside Active. */
  unassigned: boolean;
}

export const DEFAULT_BOARD_FILTERS: BoardFilters = {
  status: 'ACTIVE',
  priority: 'ALL',
  unassigned: false,
};

export function sameBoardFilters(a: BoardFilters, b: BoardFilters): boolean {
  return a.status === b.status && a.priority === b.priority && a.unassigned === b.unassigned;
}

/** Exact counts from the server for the dispatch KPIs (active bookings only). */
export interface BookingCounts {
  active: number;
  awaitingAssignment: number;
  critical: number;
}

export interface DashboardData {
  bookings: readonly BookingResponse[] | null;
  bookingTotal: number | null;
  bookingsError: string | null;
  /** Last good KPI counts; null until the first successful count refresh. */
  counts: BookingCounts | null;
  /**
   * Set when the latest count refresh failed: `counts` (if any) are then the last known values,
   * not freshly verified ones. Cleared by the next successful refresh.
   */
  countsError: string | null;
  /** When `counts` were last refreshed successfully. */
  countsUpdatedAt: Date | null;
  ambulances: readonly AmbulanceResponse[] | null;
  fleetError: string | null;
  /** When data last arrived successfully. */
  lastUpdated: Date | null;
  refreshing: boolean;
  boardFilters: BoardFilters;
  setBoardFilters: (filters: BoardFilters) => void;
  /** The status tab alone (kept for components that only switch tabs). */
  filter: BoardFilter;
  setFilter: (filter: BoardFilter) => void;
  refresh: () => Promise<void>;
}

function queryFor(filters: BoardFilters): BookingListQuery {
  const query: BookingListQuery = { limit: BOARD_PAGE_SIZE };
  if (filters.status !== 'ACTIVE') {
    query.status = filters.status;
  } else if (filters.unassigned) {
    query.status = 'REQUESTED';
  }
  if (filters.priority !== 'ALL') {
    query.priority = filters.priority;
  }
  return query;
}

async function loadCounts(client: ApiClient, signal: AbortSignal): Promise<BookingCounts> {
  const [active, awaitingAssignment, critical] = await Promise.all([
    client.countBookings({}, signal),
    client.countBookings({ status: 'REQUESTED' }, signal),
    client.countBookings({ priority: 'CRITICAL' }, signal),
  ]);
  return { active, awaitingAssignment, critical };
}

/**
 * Polls the booking list, the KPI counts and the fleet together every five seconds. A failure
 * of one keeps the last good data of all and is reported separately, so the dashboard never
 * goes blank.
 */
export function useDashboardData(client: ApiClient): DashboardData {
  const [boardFilters, setBoardFiltersState] = useState<BoardFilters>(DEFAULT_BOARD_FILTERS);
  const filtersRef = useRef<BoardFilters>(DEFAULT_BOARD_FILTERS);
  const [bookings, setBookings] = useState<readonly BookingResponse[] | null>(null);
  const [bookingTotal, setBookingTotal] = useState<number | null>(null);
  const [bookingsError, setBookingsError] = useState<string | null>(null);
  const [counts, setCounts] = useState<BookingCounts | null>(null);
  const [countsError, setCountsError] = useState<string | null>(null);
  const [countsUpdatedAt, setCountsUpdatedAt] = useState<Date | null>(null);
  const [ambulances, setAmbulances] = useState<readonly AmbulanceResponse[] | null>(null);
  const [fleetError, setFleetError] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const task = useCallback(
    async (signal: AbortSignal): Promise<void> => {
      const requested = filtersRef.current;
      setRefreshing(true);
      const [bookingResult, countResult, fleetResult] = await Promise.allSettled([
        client.listBookings(queryFor(requested), signal),
        loadCounts(client, signal),
        client.listAmbulances(signal),
      ]);
      if (signal.aborted) {
        return;
      }
      let anySuccess = false;
      // A response for filters the dispatcher has since changed is ignored.
      if (sameBoardFilters(requested, filtersRef.current)) {
        if (bookingResult.status === 'fulfilled') {
          setBookings(bookingResult.value.data);
          setBookingTotal(bookingResult.value.meta.total);
          setBookingsError(null);
          anySuccess = true;
        } else if (!isAbortedRequest(bookingResult.reason)) {
          setBookingsError(describeApiError(bookingResult.reason));
        }
      }
      // On failure the last good counts stay, flagged by countsError so they are never shown
      // as freshly verified.
      if (countResult.status === 'fulfilled') {
        setCounts(countResult.value);
        setCountsError(null);
        setCountsUpdatedAt(new Date());
      } else if (!isAbortedRequest(countResult.reason)) {
        setCountsError(describeApiError(countResult.reason));
      }
      if (fleetResult.status === 'fulfilled') {
        setAmbulances(fleetResult.value);
        setFleetError(null);
        anySuccess = true;
      } else if (!isAbortedRequest(fleetResult.reason)) {
        setFleetError(describeApiError(fleetResult.reason));
      }
      if (anySuccess) {
        setLastUpdated(new Date());
      }
      setRefreshing(false);
    },
    [client],
  );

  const { refresh } = usePolling(task);

  const setBoardFilters = useCallback(
    (next: BoardFilters): void => {
      if (sameBoardFilters(next, filtersRef.current)) {
        return;
      }
      filtersRef.current = next;
      setBoardFiltersState(next);
      setBookings(null);
      setBookingTotal(null);
      setBookingsError(null);
      void refresh();
    },
    [refresh],
  );

  const setFilter = useCallback(
    (status: BoardFilter): void => {
      setBoardFilters({ ...filtersRef.current, status });
    },
    [setBoardFilters],
  );

  return {
    bookings,
    bookingTotal,
    bookingsError,
    counts,
    countsError,
    countsUpdatedAt,
    ambulances,
    fleetError,
    lastUpdated,
    refreshing,
    boardFilters,
    setBoardFilters,
    filter: boardFilters.status,
    setFilter,
    refresh,
  };
}
