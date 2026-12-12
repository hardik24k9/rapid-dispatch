import { canAssign, type BookingAssignedEvent } from '@rapid-dispatch/contracts';

import type { Repositories } from '../../../infrastructure/database/repositories.js';
import type { UnitOfWork } from '../../../infrastructure/database/unit-of-work.js';
import type { PostCommitPublisher } from '../../../infrastructure/queue/post-commit-publisher.js';
import type { Clock } from '../../../shared/clock.js';
import { AppError, ambulanceNotFound, bookingNotFound } from '../../../shared/errors/app-error.js';
import { isTransientConcurrencyError } from '../../../shared/errors/database-errors.js';
import type { LockedAmbulance, NearestAmbulance } from '../../ambulances/ambulance-repository.js';
import { concurrentChange, requireDetail } from '../../bookings/application/booking-service.js';
import type {
  BookingDetailRecord,
  LockedBooking,
} from '../../bookings/infrastructure/booking-repository.js';

export interface DispatchOptions {
  /** Attempts per request, each in its own short transaction. */
  maxAttempts: number;
  /** Pause before each retry, outside any transaction. Index 0 is used before attempt 2. */
  retryDelaysMs: readonly number[];
  /** Longest a single statement may wait for a row lock. */
  lockTimeoutMs: number;
  /** Waits between attempts. Injected so tests can control timing. */
  sleep: (milliseconds: number) => Promise<void>;
}

export const DEFAULT_DISPATCH_OPTIONS: DispatchOptions = {
  maxAttempts: 3,
  retryDelaysMs: [25, 75],
  lockTimeoutMs: 2_000,
  sleep: (milliseconds) =>
    new Promise((resolve) => {
      setTimeout(resolve, milliseconds);
    }),
};

/**
 * A suitable ambulance exists but another transaction holds it, or a lock wait timed out.
 * The request did not change anything and can be retried.
 */
/** What a committed assignment needs for its BOOKING_ASSIGNED event. */
interface CommittedAssignment {
  detail: BookingDetailRecord;
  historyEntryId: string;
  assignedAt: Date;
}

class DispatchContention extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DispatchContention';
  }
}

/**
 * Assigns ambulances to bookings, automatically or as chosen by a dispatcher.
 *
 * Every attempt runs in one transaction that:
 *  1. locks the booking row (FOR UPDATE), so a booking is only ever assigned once;
 *  2. picks and locks one ambulance row: FOR UPDATE SKIP LOCKED for automatic selection, or
 *     FOR UPDATE on the chosen ambulance for manual assignment;
 *  3. updates booking and ambulance with conditional writes and records the history entry.
 * Locks are always taken booking first, then ambulance, on every path, so transactions can
 * never wait on each other in a cycle. The partial unique index on booking.ambulance_id is
 * the final safeguard against one ambulance holding two active bookings.
 *
 * After a successful commit, a BOOKING_ASSIGNED event is published. Publishing can never undo
 * or fail the committed assignment.
 *
 * Contention never changes the outcome rules: a CRITICAL booking is never given a BLS
 * ambulance because an AVAILABLE ALS was momentarily locked. Contended attempts are retried a
 * bounded number of times, each in a fresh transaction, then reported as retryable (409).
 */
export class DispatchService {
  private readonly options: DispatchOptions;

  constructor(
    private readonly unitOfWork: UnitOfWork<Repositories>,
    private readonly clock: Clock,
    private readonly events: PostCommitPublisher,
    options: Partial<DispatchOptions> = {},
  ) {
    this.options = { ...DEFAULT_DISPATCH_OPTIONS, ...options };
  }

  /**
   * Assigns an ambulance to a REQUESTED booking. Without `ambulanceId` the nearest eligible
   * ambulance is chosen automatically; with it, the dispatcher's choice is checked and used.
   */
  async assign(bookingId: string, ambulanceId?: string): Promise<BookingDetailRecord> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        const committed = await this.unitOfWork.run(
          (repositories) => this.assignOnce(repositories, bookingId, ambulanceId),
          {
            lockTimeoutMs: this.options.lockTimeoutMs,
          },
        );
        // Only reached after the transaction has committed.
        await this.publishAssigned(committed);
        return committed.detail;
      } catch (error) {
        const retryable = error instanceof DispatchContention || isTransientConcurrencyError(error);
        if (!retryable) {
          throw error;
        }
        if (attempt >= this.options.maxAttempts) {
          throw assignmentContended(error);
        }
        await this.options.sleep(this.options.retryDelaysMs[attempt - 1] ?? 0);
      }
    }
  }

  private async publishAssigned({
    detail,
    historyEntryId,
    assignedAt,
  }: CommittedAssignment): Promise<void> {
    if (detail.ambulance === null) {
      return;
    }
    const event: BookingAssignedEvent = {
      type: 'BOOKING_ASSIGNED',
      eventId: historyEntryId,
      occurredAt: assignedAt.toISOString(),
      bookingId: detail.id,
      bookingStatus: 'ASSIGNED',
      priority: detail.priority,
      ambulanceId: detail.ambulance.id,
      ambulanceType: detail.ambulance.type,
      vehicleNumber: detail.ambulance.vehicleNumber,
    };
    await this.events.publishCommitted(event);
  }

  private async assignOnce(
    repositories: Repositories,
    bookingId: string,
    ambulanceId: string | undefined,
  ): Promise<CommittedAssignment> {
    const { bookings, ambulances } = repositories;
    const now = this.clock.now();

    const booking = await bookings.lockForUpdate(bookingId);
    if (booking === null) {
      throw bookingNotFound();
    }
    if (!canAssign(booking.status)) {
      throw bookingNotAssignable(booking.status);
    }

    const ambulance =
      ambulanceId === undefined
        ? await this.selectNearestEligible(repositories, booking)
        : await this.checkDispatcherChoice(repositories, booking, ambulanceId);

    const claimedBooking = await bookings.transition(
      bookingId,
      'REQUESTED',
      { status: 'ASSIGNED', ambulanceId: ambulance.id, assignedAt: now },
      now,
    );
    if (!claimedBooking) {
      throw concurrentChange();
    }
    const claimedAmbulance = await ambulances.markBusyIfAvailable(ambulance.id, now);
    if (!claimedAmbulance) {
      throw ambulanceNotAvailable();
    }
    const historyEntryId = await bookings.appendHistory(bookingId, 'REQUESTED', 'ASSIGNED', now);
    const detail = requireDetail(await bookings.findDetailById(bookingId));
    return { detail, historyEntryId, assignedAt: now };
  }

  /**
   * Automatic selection by great-circle distance from the pickup point, then ambulance id.
   *
   * CRITICAL: the nearest unlocked AVAILABLE ALS. If none can be locked, committed state
   * decides: an AVAILABLE ALS that another transaction holds means "retry", never "use BLS".
   * Only when no ALS is AVAILABLE at all does it fall back to the nearest other ambulance, and
   * a BLS chosen that way is only kept if committed state still shows no AVAILABLE ALS.
   * URGENT and NORMAL: the nearest unlocked AVAILABLE ambulance of any type.
   */
  private async selectNearestEligible(
    { ambulances }: Repositories,
    booking: LockedBooking,
  ): Promise<NearestAmbulance> {
    const origin = { latitude: booking.pickupLatitude, longitude: booking.pickupLongitude };

    if (booking.priority === 'CRITICAL') {
      const als = await ambulances.lockNearestAvailable(origin, { type: 'ALS' });
      if (als !== null) {
        return als;
      }
      if (await ambulances.hasAvailable('ALS')) {
        throw new DispatchContention(
          'An ALS ambulance is available but locked by another request.',
        );
      }
      // No ALS is AVAILABLE. ALS stays first in the ordering in case one was released meanwhile.
      const fallback = await ambulances.lockNearestAvailable(origin, { preferAls: true });
      if (fallback !== null) {
        // Between the check above and this query, an ALS may have become AVAILABLE and been
        // locked by another assignment, so SKIP LOCKED passed over it. Check committed state
        // again before settling for BLS; if an ALS is AVAILABLE, roll back and retry instead.
        if (fallback.type !== 'ALS' && (await ambulances.hasAvailable('ALS'))) {
          throw new DispatchContention(
            'An ALS ambulance became available while falling back to BLS.',
          );
        }
        return fallback;
      }
    } else {
      const nearest = await ambulances.lockNearestAvailable(origin);
      if (nearest !== null) {
        return nearest;
      }
    }

    if (await ambulances.hasAvailable()) {
      throw new DispatchContention('Every available ambulance is locked by another request.');
    }
    throw new AppError(409, 'NO_AMBULANCE_AVAILABLE', 'No ambulance is available right now.', {
      retryable: true,
    });
  }

  /**
   * Dispatcher-selected ambulance. The ambulance must exist and be AVAILABLE, and a CRITICAL
   * booking may only be given a BLS ambulance when no ALS ambulance is AVAILABLE.
   */
  private async checkDispatcherChoice(
    { ambulances }: Repositories,
    booking: LockedBooking,
    ambulanceId: string,
  ): Promise<LockedAmbulance> {
    const ambulance = await ambulances.lockById(ambulanceId);
    if (ambulance === null) {
      throw ambulanceNotFound();
    }
    if (ambulance.status !== 'AVAILABLE') {
      throw ambulanceNotAvailable();
    }
    if (
      booking.priority === 'CRITICAL' &&
      ambulance.type !== 'ALS' &&
      (await ambulances.hasAvailable('ALS'))
    ) {
      throw new AppError(
        409,
        'ALS_REQUIRED',
        'An ALS ambulance is available. A CRITICAL booking must be assigned an ALS ambulance.',
      );
    }
    return ambulance;
  }
}

function bookingNotAssignable(currentStatus: string): AppError {
  return new AppError(
    409,
    'BOOKING_NOT_ASSIGNABLE',
    'Only REQUESTED bookings can be assigned an ambulance.',
    {
      currentStatus,
    },
  );
}

function ambulanceNotAvailable(): AppError {
  return new AppError(409, 'AMBULANCE_NOT_AVAILABLE', 'The ambulance is not available.');
}

function assignmentContended(cause: unknown): AppError {
  const error = new AppError(
    409,
    'ASSIGNMENT_CONTENDED',
    'The booking or a suitable ambulance is being updated by another request. Please retry.',
    { retryable: true },
  );
  error.cause = cause;
  return error;
}
