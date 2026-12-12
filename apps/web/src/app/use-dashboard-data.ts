import type { AmbulanceResponse, BookingResponse } from '@rapid-dispatch/contracts';
import { useCallback, useRef, useState } from 'react';

import { BOARD_PAGE_SIZE, type BoardFilter } from '../features/bookings/booking-presentation';
import { usePolling } from '../hooks/use-polling';
import type { ApiClient, BookingListQuery } from '../lib/api/api-client';
import { describeApiError, isAbortedRequest } from '../lib/api/errors';

export interface DashboardData {
  bookings: readonly BookingResponse[] | null;
  bookingTotal: number | null;
  bookingsError: string | null;
  ambulances: readonly AmbulanceResponse[] | null;
  fleetError: string | null;
  /** When data last arrived successfully. */
  lastUpdated: Date | null;
  refreshing: boolean;
  filter: BoardFilter;
  setFilter: (filter: BoardFilter) => void;
  refresh: () => Promise<void>;
}

function queryFor(filter: BoardFilter): BookingListQuery {
  return filter === 'ACTIVE'
    ? { limit: BOARD_PAGE_SIZE }
    : { status: filter, limit: BOARD_PAGE_SIZE };
}

/**
 * Polls the booking list and the fleet together every five seconds. A failure of one keeps the
 * last good data of both and is reported separately, so the dashboard never goes blank.
 */
export function useDashboardData(client: ApiClient): DashboardData {
  const [filter, setFilterState] = useState<BoardFilter>('ACTIVE');
  const filterRef = useRef<BoardFilter>('ACTIVE');
  const [bookings, setBookings] = useState<readonly BookingResponse[] | null>(null);
  const [bookingTotal, setBookingTotal] = useState<number | null>(null);
  const [bookingsError, setBookingsError] = useState<string | null>(null);
  const [ambulances, setAmbulances] = useState<readonly AmbulanceResponse[] | null>(null);
  const [fleetError, setFleetError] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const task = useCallback(
    async (signal: AbortSignal): Promise<void> => {
      const requestedFilter = filterRef.current;
      setRefreshing(true);
      const [bookingResult, fleetResult] = await Promise.allSettled([
        client.listBookings(queryFor(requestedFilter), signal),
        client.listAmbulances(signal),
      ]);
      if (signal.aborted) {
        return;
      }
      let anySuccess = false;
      // A response for a filter the dispatcher has since left is ignored.
      if (requestedFilter === filterRef.current) {
        if (bookingResult.status === 'fulfilled') {
          setBookings(bookingResult.value.data);
          setBookingTotal(bookingResult.value.meta.total);
          setBookingsError(null);
          anySuccess = true;
        } else if (!isAbortedRequest(bookingResult.reason)) {
          setBookingsError(describeApiError(bookingResult.reason));
        }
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

  const setFilter = useCallback(
    (next: BoardFilter): void => {
      if (next === filterRef.current) {
        return;
      }
      filterRef.current = next;
      setFilterState(next);
      setBookings(null);
      setBookingTotal(null);
      setBookingsError(null);
      void refresh();
    },
    [refresh],
  );

  return {
    bookings,
    bookingTotal,
    bookingsError,
    ambulances,
    fleetError,
    lastUpdated,
    refreshing,
    filter,
    setFilter,
    refresh,
  };
}
