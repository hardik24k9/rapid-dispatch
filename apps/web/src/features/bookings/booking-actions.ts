import {
  canAssign,
  getStatusUpdateOptions,
  isTerminalStatus,
  type BookingStatus,
  type StatusUpdateTarget,
} from '@rapid-dispatch/contracts';

export interface BookingActionSet {
  /** Whether the explicit assignment operation is offered. */
  canAssign: boolean;
  /** Status changes offered through PATCH /bookings/:id/status, in lifecycle order. */
  statusTargets: readonly StatusUpdateTarget[];
  /** COMPLETED or CANCELLED: nothing more can happen. */
  isTerminal: boolean;
}

/**
 * The actions a dispatcher may take, derived entirely from the shared transition map so the
 * dashboard and the API always agree. The API still enforces every rule.
 */
export function getBookingActions(status: BookingStatus): BookingActionSet {
  return {
    canAssign: canAssign(status),
    statusTargets: getStatusUpdateOptions(status),
    isTerminal: isTerminalStatus(status),
  };
}

export const STATUS_ACTION_LABELS: Readonly<Record<StatusUpdateTarget, string>> = {
  EN_ROUTE: 'Mark en route',
  AT_PICKUP: 'Arrived at pickup',
  TO_HOSPITAL: 'Transporting to hospital',
  COMPLETED: 'Complete booking',
  CANCELLED: 'Cancel booking',
};
