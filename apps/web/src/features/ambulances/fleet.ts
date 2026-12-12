import type { AmbulanceResponse } from '@rapid-dispatch/contracts';

export interface FleetSummary {
  total: number;
  available: number;
  busy: number;
}

export function summarizeFleet(fleet: readonly Pick<AmbulanceResponse, 'status'>[]): FleetSummary {
  const available = fleet.filter((ambulance) => ambulance.status === 'AVAILABLE').length;
  return { total: fleet.length, available, busy: fleet.length - available };
}

/** Available vehicles first, then ALS before BLS, then by vehicle number. */
export function sortFleet<T extends Pick<AmbulanceResponse, 'status' | 'type' | 'vehicleNumber'>>(
  fleet: readonly T[],
): T[] {
  return [...fleet].sort((a, b) => {
    if (a.status !== b.status) {
      return a.status === 'AVAILABLE' ? -1 : 1;
    }
    if (a.type !== b.type) {
      return a.type === 'ALS' ? -1 : 1;
    }
    return a.vehicleNumber.localeCompare(b.vehicleNumber);
  });
}
