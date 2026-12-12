import { describe, expect, it } from 'vitest';

import { DOMAIN_EVENT_TYPES, domainEventSchema } from '../src/index.js';

const base = {
  eventId: '2f1c6a3e-5b7d-4c1a-9e2f-0a1b2c3d4e5f',
  bookingId: '7f9c2f61-7a1d-4bb8-9a51-2f5e8f9c1a00',
  ambulanceId: '0b9e8d7c-6a5b-4c3d-8e1f-2a3b4c5d6e7f',
  occurredAt: '2026-12-12T09:00:00.000Z',
  priority: 'CRITICAL',
};
const assigned = {
  ...base,
  type: 'BOOKING_ASSIGNED',
  bookingStatus: 'ASSIGNED',
  ambulanceType: 'ALS',
  vehicleNumber: 'TS09ZZ0001',
};
const completed = { ...base, type: 'BOOKING_COMPLETED', bookingStatus: 'COMPLETED' };

describe('domain events', () => {
  it('defines exactly the assignment and completion events', () => {
    expect(DOMAIN_EVENT_TYPES).toEqual(['BOOKING_ASSIGNED', 'BOOKING_COMPLETED']);
  });

  it.each([assigned, completed])('accepts a valid $type event', (event) => {
    expect(domainEventSchema.parse(event)).toEqual(event);
  });

  it.each([
    ['a cancellation event', { ...base, type: 'BOOKING_CANCELLED', bookingStatus: 'CANCELLED' }],
    ['a creation event', { ...base, type: 'BOOKING_CREATED', bookingStatus: 'REQUESTED' }],
    ['a mismatched status', { ...completed, bookingStatus: 'ASSIGNED' }],
    ['a missing event id', { ...completed, eventId: undefined }],
    ['a non-UUID booking id', { ...completed, bookingId: 'B-1' }],
    ['a timestamp without offset', { ...completed, occurredAt: '2026-12-12 09:00' }],
    ['a patient name', { ...completed, patientName: 'Synthetic Patient' }],
    ['a phone number', { ...assigned, patientPhone: '+910000000000' }],
    ['pickup coordinates', { ...assigned, pickupLatitude: 17.4, pickupLongitude: 78.4 }],
  ])('rejects %s', (_label, event) => {
    expect(domainEventSchema.safeParse(event).success).toBe(false);
  });
});
