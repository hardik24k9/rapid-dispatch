import type { BookingPriority, BookingStatus } from '@rapid-dispatch/contracts';

import type { Tone } from '../../components/ui/Badge';

export const PRIORITY_LABELS: Readonly<Record<BookingPriority, string>> = {
  CRITICAL: 'Critical',
  URGENT: 'Urgent',
  NORMAL: 'Normal',
};

export const PRIORITY_TONES: Readonly<Record<BookingPriority, Tone>> = {
  CRITICAL: 'critical',
  URGENT: 'urgent',
  NORMAL: 'neutral',
};

/**
 * Colour accents per priority, shared by the board, the booking form and the details dialog so
 * the same priority always looks the same.
 */
export const PRIORITY_ACCENTS: Readonly<
  Record<BookingPriority, { stripe: string; selected: string }>
> = {
  CRITICAL: {
    stripe: 'border-l-red-600',
    selected: 'border-red-600 bg-red-50 ring-1 ring-red-600 dark:bg-red-500/10',
  },
  URGENT: {
    stripe: 'border-l-amber-500',
    selected: 'border-amber-500 bg-amber-50 ring-1 ring-amber-500 dark:bg-amber-400/10',
  },
  NORMAL: {
    stripe: 'border-l-line-strong',
    selected: 'border-fg-subtle bg-surface-muted ring-1 ring-fg-subtle',
  },
};

export const STATUS_LABELS: Readonly<Record<BookingStatus, string>> = {
  REQUESTED: 'Requested',
  ASSIGNED: 'Assigned',
  EN_ROUTE: 'En route',
  AT_PICKUP: 'At pickup',
  TO_HOSPITAL: 'To hospital',
  COMPLETED: 'Completed',
  CANCELLED: 'Cancelled',
};

export const STATUS_TONES: Readonly<Record<BookingStatus, Tone>> = {
  REQUESTED: 'pending',
  ASSIGNED: 'info',
  EN_ROUTE: 'progress',
  AT_PICKUP: 'progress',
  TO_HOSPITAL: 'progress',
  COMPLETED: 'success',
  CANCELLED: 'muted',
};

/** First eight characters of the id, as shown to dispatchers. */
export function shortReference(id: string): string {
  return id.slice(0, 8).toUpperCase();
}

export function formatCoordinates(latitude: number, longitude: number): string {
  return `${latitude.toFixed(4)}, ${longitude.toFixed(4)}`;
}

const TIME_FORMAT = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

const DATE_TIME_FORMAT = new Intl.DateTimeFormat(undefined, {
  day: '2-digit',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

export function formatTime(iso: string | Date): string {
  return TIME_FORMAT.format(typeof iso === 'string' ? new Date(iso) : iso);
}

export function formatDateTime(iso: string): string {
  return DATE_TIME_FORMAT.format(new Date(iso));
}

/** "just now", "4 min", "1 h 12 min". `now` is passed in so the result is deterministic. */
export function formatElapsed(fromIso: string, now: Date): string {
  const minutes = Math.floor((now.getTime() - Date.parse(fromIso)) / 60_000);
  if (minutes < 1) {
    return 'just now';
  }
  if (minutes < 60) {
    return `${String(minutes)} min`;
  }
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${String(hours)} h` : `${String(hours)} h ${String(rest)} min`;
}

export type BoardFilter = 'ACTIVE' | 'COMPLETED' | 'CANCELLED';

export const BOARD_FILTERS: readonly { value: BoardFilter; label: string }[] = [
  { value: 'ACTIVE', label: 'Active' },
  { value: 'COMPLETED', label: 'Completed' },
  { value: 'CANCELLED', label: 'Cancelled' },
];

/** The board shows at most this many bookings (the API's maximum page size). */
export const BOARD_PAGE_SIZE = 100;

export interface BoardSummary {
  /** All matching bookings on the server (meta.total), not just those received. */
  total: number;
  /** Bookings received and shown on the board. */
  shown: number;
  /** True when the server has more matching bookings than were received. */
  truncated: boolean;
  /** Counted among the shown bookings only. */
  awaitingAssignment: number;
  /** Counted among the shown bookings only. */
  critical: number;
}

/**
 * KPI figures for the board. `serverTotal` is the API's meta.total; when it exceeds the bookings
 * received, the per-status and per-priority counts cover only the shown bookings, and
 * `truncated` says so.
 */
export function summarizeBoard(
  bookings: readonly { status: BookingStatus; priority: BookingPriority }[],
  serverTotal: number | null,
): BoardSummary {
  const shown = bookings.length;
  const total = serverTotal === null ? shown : Math.max(serverTotal, shown);
  return {
    total,
    shown,
    truncated: total > shown,
    awaitingAssignment: bookings.filter((booking) => booking.status === 'REQUESTED').length,
    critical: bookings.filter((booking) => booking.priority === 'CRITICAL').length,
  };
}
