export const BOOKING_STATUSES = [
  'REQUESTED',
  'ASSIGNED',
  'EN_ROUTE',
  'AT_PICKUP',
  'TO_HOSPITAL',
  'COMPLETED',
  'CANCELLED',
] as const;
export type BookingStatus = (typeof BOOKING_STATUSES)[number];

/** Statuses in which a booking holds an ambulance. At most one per ambulance at a time. */
export const ACTIVE_BOOKING_STATUSES = [
  'ASSIGNED',
  'EN_ROUTE',
  'AT_PICKUP',
  'TO_HOSPITAL',
] as const satisfies readonly BookingStatus[];
export type ActiveBookingStatus = (typeof ACTIVE_BOOKING_STATUSES)[number];

/** Highest priority first. This order is also the dispatcher board's sort order. */
export const BOOKING_PRIORITIES = ['CRITICAL', 'URGENT', 'NORMAL'] as const;
export type BookingPriority = (typeof BOOKING_PRIORITIES)[number];

export const AMBULANCE_TYPES = ['BLS', 'ALS'] as const;
export type AmbulanceType = (typeof AMBULANCE_TYPES)[number];

export const AMBULANCE_STATUSES = ['AVAILABLE', 'BUSY'] as const;
export type AmbulanceStatus = (typeof AMBULANCE_STATUSES)[number];

export function isActiveBookingStatus(status: BookingStatus): status is ActiveBookingStatus {
  return (ACTIVE_BOOKING_STATUSES as readonly BookingStatus[]).includes(status);
}
