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

export type FleetTypeFilter = 'ALL' | 'ALS' | 'BLS';
export type FleetAvailabilityFilter = 'ALL' | 'AVAILABLE' | 'BUSY';

export interface FleetFilters {
  /** Matched against the vehicle registration and the call sign, ignoring case and spaces. */
  query: string;
  type: FleetTypeFilter;
  availability: FleetAvailabilityFilter;
}

export const DEFAULT_FLEET_FILTERS: FleetFilters = { query: '', type: 'ALL', availability: 'ALL' };

export function hasActiveFleetFilters(filters: FleetFilters): boolean {
  return filters.query.trim() !== '' || filters.type !== 'ALL' || filters.availability !== 'ALL';
}

function normalize(value: string): string {
  return value.toLowerCase().replace(/[\s-]+/g, '');
}

/** Applies search, type and availability together (all must match). */
export function filterFleet<
  T extends Pick<AmbulanceResponse, 'vehicleNumber' | 'callSign' | 'type' | 'status'>,
>(fleet: readonly T[], filters: FleetFilters): T[] {
  const query = normalize(filters.query);
  return fleet.filter(
    (ambulance) =>
      (filters.type === 'ALL' || ambulance.type === filters.type) &&
      (filters.availability === 'ALL' || ambulance.status === filters.availability) &&
      (query === '' ||
        normalize(ambulance.vehicleNumber).includes(query) ||
        (ambulance.callSign !== null && normalize(ambulance.callSign).includes(query))),
  );
}

const EARTH_RADIUS_KM = 6371;

/**
 * Straight-line (great-circle) distance in kilometres, for display only. The API makes the
 * actual assignment decision with its own calculation.
 */
export function distanceKm(
  from: { latitude: number; longitude: number },
  to: { latitude: number; longitude: number },
): number {
  const toRadians = (degrees: number): number => (degrees * Math.PI) / 180;
  const dLat = toRadians(to.latitude - from.latitude);
  const dLon = toRadians(to.longitude - from.longitude);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(from.latitude)) * Math.cos(toRadians(to.latitude)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

export interface AssignmentOption<T> {
  ambulance: T;
  distanceKm: number;
  /** Why the API would refuse this vehicle, or null when it can be chosen. */
  unavailableReason: string | null;
}

/**
 * Available ambulances for a booking, nearest first, mirroring the API's rules so the dispatcher
 * only sees choices the API accepts: a CRITICAL booking may only take a BLS ambulance when no
 * ALS ambulance is available. The API still validates every request.
 */
export function assignmentOptions<T extends AmbulanceResponse>(
  fleet: readonly T[],
  booking: { priority: string; pickupLatitude: number; pickupLongitude: number },
): AssignmentOption<T>[] {
  const available = fleet.filter((ambulance) => ambulance.status === 'AVAILABLE');
  const alsAvailable = available.some((ambulance) => ambulance.type === 'ALS');
  const pickup = { latitude: booking.pickupLatitude, longitude: booking.pickupLongitude };
  return available
    .map((ambulance) => ({
      ambulance,
      distanceKm: distanceKm(pickup, ambulance),
      unavailableReason:
        booking.priority === 'CRITICAL' && ambulance.type === 'BLS' && alsAvailable
          ? 'Critical bookings need an ALS ambulance while one is available.'
          : null,
    }))
    .sort(
      (a, b) =>
        Number(a.unavailableReason !== null) - Number(b.unavailableReason !== null) ||
        a.distanceKm - b.distanceKm ||
        a.ambulance.id.localeCompare(b.ambulance.id),
    );
}
