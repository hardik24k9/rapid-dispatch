import {
  BOOKING_STATUSES,
  canApplyStatusUpdate,
  getStatusUpdateOptions,
  type BookingCompletedEvent,
  type BookingStatus,
  type CreateBookingRequest,
  type ListBookingsQuery,
  type PaginationMeta,
  type StatusUpdateTarget,
} from '@rapid-dispatch/contracts';

import type { Repositories } from '../../../infrastructure/database/repositories.js';
import type { UnitOfWork } from '../../../infrastructure/database/unit-of-work.js';
import type { PostCommitPublisher } from '../../../infrastructure/queue/post-commit-publisher.js';
import type { Clock } from '../../../shared/clock.js';
import { AppError, bookingNotFound } from '../../../shared/errors/app-error.js';
import type {
  BookingDetailRecord,
  BookingRecord,
  BookingTransitionData,
} from '../infrastructure/booking-repository.js';

/** Statuses shown when no status filter is given: everything except COMPLETED and CANCELLED. */
export const DEFAULT_LIST_STATUSES: readonly BookingStatus[] = BOOKING_STATUSES.filter(
  (status) => status !== 'COMPLETED' && status !== 'CANCELLED',
);

export interface BookingListResult {
  items: BookingRecord[];
  meta: PaginationMeta;
}

export function buildPaginationMeta(page: number, limit: number, total: number): PaginationMeta {
  return { page, limit, total, totalPages: Math.ceil(total / limit) };
}

export interface BookingServiceOptions {
  /** Longest a status change may wait for the booking or ambulance row lock. */
  lockTimeoutMs: number;
}

export class BookingService {
  constructor(
    private readonly unitOfWork: UnitOfWork<Repositories>,
    private readonly clock: Clock,
    private readonly events: PostCommitPublisher,
    private readonly options: BookingServiceOptions = { lockTimeoutMs: 2_000 },
  ) {}

  /** Creates a REQUESTED booking and its initial NULL -> REQUESTED history entry together. */
  createBooking(input: CreateBookingRequest): Promise<BookingDetailRecord> {
    const now = this.clock.now();
    return this.unitOfWork.run(async ({ bookings }) => {
      const booking = await bookings.create(input, now);
      await bookings.appendHistory(booking.id, null, 'REQUESTED', now);
      return requireDetail(await bookings.findDetailById(booking.id));
    });
  }

  /** Lists one page. Count and page are read in one snapshot so the totals match. */
  listBookings(query: ListBookingsQuery): Promise<BookingListResult> {
    const filter = {
      statuses: query.status === undefined ? DEFAULT_LIST_STATUSES : [query.status],
      ...(query.priority === undefined ? {} : { priority: query.priority }),
    };
    const offset = (query.page - 1) * query.limit;
    return this.unitOfWork.run(
      async ({ bookings }) => {
        const { items, total } = await bookings.list(filter, offset, query.limit);
        return { items, meta: buildPaginationMeta(query.page, query.limit, total) };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  async getBooking(id: string): Promise<BookingDetailRecord> {
    return requireDetail(await this.unitOfWork.repositories.bookings.findDetailById(id));
  }

  /**
   * Applies a status change allowed by the booking lifecycle. Completion and cancellation
   * release the assigned ambulance. After a completion commits, BOOKING_COMPLETED is published. The booking row is locked first and the ambulance second,
   * the same order assignment uses, and booking, ambulance and history change together.
   */
  async updateStatus(id: string, target: StatusUpdateTarget): Promise<BookingDetailRecord> {
    const now = this.clock.now();
    const committed = await this.unitOfWork.run(
      async ({ bookings, ambulances }) => {
        const booking = await bookings.lockForUpdate(id);
        if (booking === null) {
          throw bookingNotFound();
        }
        if (!canApplyStatusUpdate(booking.status, target)) {
          throw new AppError(
            409,
            'INVALID_STATUS_TRANSITION',
            `A booking cannot move from ${booking.status} to ${target}.`,
            {
              currentStatus: booking.status,
              requestedStatus: target,
              allowedStatuses: getStatusUpdateOptions(booking.status),
            },
          );
        }

        const data: BookingTransitionData = {
          status: target,
          ...(target === 'COMPLETED' ? { completedAt: now } : {}),
          ...(target === 'CANCELLED' ? { cancelledAt: now } : {}),
        };
        // Still conditional, as a second safeguard behind the row lock.
        const changed = await bookings.transition(id, booking.status, data, now);
        if (!changed) {
          throw concurrentChange();
        }

        if ((target === 'COMPLETED' || target === 'CANCELLED') && booking.ambulanceId !== null) {
          await ambulances.markAvailable(booking.ambulanceId, now);
        }
        const historyEntryId = await bookings.appendHistory(id, booking.status, target, now);
        return { detail: requireDetail(await bookings.findDetailById(id)), historyEntryId };
      },
      { lockTimeoutMs: this.options.lockTimeoutMs },
    );

    // Only reached after the transaction has committed.
    const { detail, historyEntryId } = committed;
    if (target === 'COMPLETED' && detail.ambulanceId !== null) {
      const event: BookingCompletedEvent = {
        type: 'BOOKING_COMPLETED',
        eventId: historyEntryId,
        occurredAt: now.toISOString(),
        bookingId: detail.id,
        bookingStatus: 'COMPLETED',
        priority: detail.priority,
        ambulanceId: detail.ambulanceId,
      };
      await this.events.publishCommitted(event);
    }
    return detail;
  }
}

export function requireDetail(booking: BookingDetailRecord | null): BookingDetailRecord {
  if (booking === null) {
    throw bookingNotFound();
  }
  return booking;
}

export function concurrentChange(): AppError {
  return new AppError(
    409,
    'CONFLICT',
    'The booking was changed by another request. Reload it and try again.',
  );
}
