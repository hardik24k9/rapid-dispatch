import type { BookingStatus } from './enums.js';

/**
 * The single source of truth for the booking lifecycle.
 * Both the API and the dashboard derive allowed actions from this map.
 */
export const BOOKING_TRANSITIONS: Readonly<Record<BookingStatus, readonly BookingStatus[]>> = {
  REQUESTED: ['ASSIGNED', 'CANCELLED'],
  ASSIGNED: ['EN_ROUTE', 'CANCELLED'],
  EN_ROUTE: ['AT_PICKUP', 'CANCELLED'],
  AT_PICKUP: ['TO_HOSPITAL', 'CANCELLED'],
  TO_HOSPITAL: ['COMPLETED'],
  COMPLETED: [],
  CANCELLED: [],
};

/**
 * Statuses the generic status-update operation may set.
 * ASSIGNED is excluded: it is reached only through the explicit assignment operation.
 */
export const STATUS_UPDATE_TARGETS = [
  'EN_ROUTE',
  'AT_PICKUP',
  'TO_HOSPITAL',
  'COMPLETED',
  'CANCELLED',
] as const satisfies readonly BookingStatus[];
export type StatusUpdateTarget = (typeof STATUS_UPDATE_TARGETS)[number];

export function getNextStatuses(from: BookingStatus): readonly BookingStatus[] {
  return BOOKING_TRANSITIONS[from];
}

export function canTransition(from: BookingStatus, to: BookingStatus): boolean {
  return BOOKING_TRANSITIONS[from].includes(to);
}

export function isTerminalStatus(status: BookingStatus): boolean {
  return BOOKING_TRANSITIONS[status].length === 0;
}

export function isStatusUpdateTarget(status: BookingStatus): status is StatusUpdateTarget {
  return (STATUS_UPDATE_TARGETS as readonly BookingStatus[]).includes(status);
}

/** Whether the generic status-update operation may move a booking from `from` to `to`. */
export function canApplyStatusUpdate(from: BookingStatus, to: BookingStatus): boolean {
  return isStatusUpdateTarget(to) && canTransition(from, to);
}

/** Statuses the generic status-update operation offers for a booking in `from`. */
export function getStatusUpdateOptions(from: BookingStatus): readonly StatusUpdateTarget[] {
  return BOOKING_TRANSITIONS[from].filter(isStatusUpdateTarget);
}

/** Whether the explicit assignment operation may run for a booking in `status`. */
export function canAssign(status: BookingStatus): boolean {
  return canTransition(status, 'ASSIGNED');
}
