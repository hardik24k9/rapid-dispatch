import { canAssign } from '@rapid-dispatch/contracts';

import type { Repositories } from '../../../infrastructure/database/repositories.js';
import type { UnitOfWork } from '../../../infrastructure/database/unit-of-work.js';
import type { Clock } from '../../../shared/clock.js';
import { AppError, ambulanceNotFound, bookingNotFound } from '../../../shared/errors/app-error.js';
import { concurrentChange, requireDetail } from '../../bookings/application/booking-service.js';
import type { BookingDetailRecord } from '../../bookings/infrastructure/booking-repository.js';

/**
 * Assigns a dispatcher-chosen ambulance to a booking.
 *
 * This is the boundary that ambulance selection (nearest eligible, ALS preference) and the
 * row-locking strategy will plug into. Here the ambulance is named by the caller, and each
 * write is a conditional update so that a booking or ambulance that changed in the meantime
 * is rejected instead of being overwritten.
 */
export class AssignmentService {
  constructor(
    private readonly unitOfWork: UnitOfWork<Repositories>,
    private readonly clock: Clock,
  ) {}

  assignAmbulance(bookingId: string, ambulanceId: string): Promise<BookingDetailRecord> {
    const now = this.clock.now();
    return this.unitOfWork.run(async ({ bookings, ambulances }) => {
      const booking = await bookings.findById(bookingId);
      if (booking === null) {
        throw bookingNotFound();
      }
      if (!canAssign(booking.status)) {
        throw bookingNotAssignable(booking.status);
      }

      const ambulance = await ambulances.findById(ambulanceId);
      if (ambulance === null) {
        throw ambulanceNotFound();
      }
      if (ambulance.status !== 'AVAILABLE') {
        throw ambulanceNotAvailable();
      }

      // Booking first, then ambulance: the lock order every booking/ambulance write follows.
      const claimedBooking = await bookings.transition(
        bookingId,
        'REQUESTED',
        { status: 'ASSIGNED', ambulanceId, assignedAt: now },
        now,
      );
      if (!claimedBooking) {
        throw concurrentChange();
      }
      const claimedAmbulance = await ambulances.markBusyIfAvailable(ambulanceId, now);
      if (!claimedAmbulance) {
        throw ambulanceNotAvailable();
      }

      await bookings.appendHistory(bookingId, 'REQUESTED', 'ASSIGNED', now);
      return requireDetail(await bookings.findDetailById(bookingId));
    });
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
