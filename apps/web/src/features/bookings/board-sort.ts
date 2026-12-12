import { BOOKING_PRIORITIES, type BookingPriority } from '@rapid-dispatch/contracts';

/** The fields the board order depends on. */
export interface BoardSortable {
  id: string;
  priority: BookingPriority;
  createdAt: string;
}

const PRIORITY_RANK: Readonly<Record<BookingPriority, number>> = Object.fromEntries(
  BOOKING_PRIORITIES.map((priority, index) => [priority, index]),
) as Record<BookingPriority, number>;

/**
 * Board order: CRITICAL, then URGENT, then NORMAL; oldest first within a priority; booking id
 * as a final tie-breaker so the order is the same on every render and every client.
 * Returns a new array and never modifies the input.
 */
export function sortBookingsForBoard<T extends BoardSortable>(bookings: readonly T[]): T[] {
  return [...bookings].sort(compareForBoard);
}

export function compareForBoard(a: BoardSortable, b: BoardSortable): number {
  const byPriority = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
  if (byPriority !== 0) {
    return byPriority;
  }
  const byAge = Date.parse(a.createdAt) - Date.parse(b.createdAt);
  if (byAge !== 0) {
    return byAge;
  }
  if (a.id === b.id) {
    return 0;
  }
  return a.id < b.id ? -1 : 1;
}
