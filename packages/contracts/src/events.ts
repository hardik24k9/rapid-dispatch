import { z } from 'zod';

import { AMBULANCE_TYPES, BOOKING_PRIORITIES } from './enums.js';

/**
 * Domain events published after a booking change has been committed.
 *
 * `eventId` is the id of the booking_status_history row written in the same transaction, so
 * each committed transition yields exactly one event id and a repeated delivery of the same
 * event can be recognised.
 *
 * Payloads carry identifiers, status, priority and timestamps only: never patient names,
 * phone numbers or pickup coordinates.
 */
export const DOMAIN_EVENT_TYPES = ['BOOKING_ASSIGNED', 'BOOKING_COMPLETED'] as const;
export type DomainEventType = (typeof DOMAIN_EVENT_TYPES)[number];

const eventBase = {
  eventId: z.uuid(),
  /** When the transition happened (the history entry's timestamp). */
  occurredAt: z.iso.datetime({ offset: true }),
  bookingId: z.uuid(),
  priority: z.enum(BOOKING_PRIORITIES),
  ambulanceId: z.uuid(),
};

export const bookingAssignedEventSchema = z.strictObject({
  ...eventBase,
  type: z.literal('BOOKING_ASSIGNED'),
  bookingStatus: z.literal('ASSIGNED'),
  ambulanceType: z.enum(AMBULANCE_TYPES),
  vehicleNumber: z.string().min(1),
});
export type BookingAssignedEvent = z.infer<typeof bookingAssignedEventSchema>;

export const bookingCompletedEventSchema = z.strictObject({
  ...eventBase,
  type: z.literal('BOOKING_COMPLETED'),
  bookingStatus: z.literal('COMPLETED'),
});
export type BookingCompletedEvent = z.infer<typeof bookingCompletedEventSchema>;

export const domainEventSchema = z.discriminatedUnion('type', [
  bookingAssignedEventSchema,
  bookingCompletedEventSchema,
]);
export type DomainEvent = z.infer<typeof domainEventSchema>;
