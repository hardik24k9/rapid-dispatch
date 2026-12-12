import type { BookingResponse } from '@rapid-dispatch/contracts';
import { useCallback, useMemo, useState } from 'react';

import { BOARD_PAGE_SIZE } from '../features/bookings/booking-presentation';
import { usePolling } from '../hooks/use-polling';
import type { ApiClient } from '../lib/api/api-client';
import { isAbortedRequest } from '../lib/api/errors';

/** Active bookings indexed by the ambulance they hold. */
export type AssignmentMap = ReadonlyMap<string, BookingResponse>;

function indexByAmbulance(bookings: readonly BookingResponse[]): AssignmentMap {
  const map = new Map<string, BookingResponse>();
  for (const booking of bookings) {
    if (booking.ambulance !== null) {
      map.set(booking.ambulance.id, booking);
    }
  }
  return map;
}

/**
 * Which active booking each busy ambulance is on, for the Fleet view. When the dashboard
 * already holds the complete active-booking list (`known`), that is reused and nothing extra is
 * requested; otherwise the active bookings are polled separately, only while `enabled`.
 */
export function useFleetAssignments(
  client: ApiClient,
  enabled: boolean,
  known: readonly BookingResponse[] | null,
): AssignmentMap | null {
  const [fetched, setFetched] = useState<readonly BookingResponse[] | null>(null);
  const fetchOwn = enabled && known === null;

  const task = useCallback(
    async (signal: AbortSignal): Promise<void> => {
      try {
        const response = await client.listBookings({ limit: BOARD_PAGE_SIZE }, signal);
        setFetched(response.data);
      } catch (error) {
        // Booking context is secondary: on failure keep the last result instead of an error
        // (the fleet itself reports connection problems). Aborts are expected on unmount.
        void isAbortedRequest(error);
      }
    },
    [client],
  );
  usePolling(task, { enabled: fetchOwn });

  return useMemo(() => {
    const source = known ?? fetched;
    return source === null ? null : indexByAmbulance(source);
  }, [known, fetched]);
}
