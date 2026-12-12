import { describe, expect, it } from 'vitest';

import {
  MAX_PAGE,
  MAX_PAGE_SIZE,
  assignBookingRequestSchema,
  bookingIdParamsSchema,
  createBookingRequestSchema,
  listBookingsQuerySchema,
  updateBookingStatusRequestSchema,
} from '../src/index.js';

const validBooking = {
  patientName: 'Synthetic Patient',
  patientPhone: '+91 90000 00000',
  pickupLatitude: 17.4375,
  pickupLongitude: 78.4482,
  destinationHospital: 'Synthetic General Hospital',
  priority: 'CRITICAL',
} as const;

describe('createBookingRequestSchema', () => {
  it('accepts a valid booking and trims text fields', () => {
    const parsed = createBookingRequestSchema.parse({
      ...validBooking,
      patientName: '  Synthetic Patient  ',
      destinationHospital: ' Synthetic General Hospital ',
    });
    expect(parsed.patientName).toBe('Synthetic Patient');
    expect(parsed.destinationHospital).toBe('Synthetic General Hospital');
  });

  it.each(['CRITICAL', 'URGENT', 'NORMAL'])('accepts priority %s', (priority) => {
    expect(createBookingRequestSchema.safeParse({ ...validBooking, priority }).success).toBe(true);
  });

  it.each([
    ['missing patient name', { patientName: undefined }],
    ['blank patient name', { patientName: '   ' }],
    ['overlong patient name', { patientName: 'x'.repeat(101) }],
    ['phone with letters', { patientPhone: '+91 9000O 00000' }],
    ['phone with too few digits', { patientPhone: '12345' }],
    ['overlong phone', { patientPhone: '+91 9000 0000 0000 00' }],
    ['latitude above 90', { pickupLatitude: 90.5 }],
    ['longitude below -180', { pickupLongitude: -180.5 }],
    ['coordinate as string', { pickupLatitude: '17.4' }],
    ['blank hospital', { destinationHospital: '' }],
    ['unknown priority', { priority: 'LOW' }],
  ])('rejects %s', (_label, override) => {
    expect(createBookingRequestSchema.safeParse({ ...validBooking, ...override }).success).toBe(
      false,
    );
  });

  it.each([
    ['status', { status: 'ASSIGNED' }],
    ['ambulanceId', { ambulanceId: '7f9c2f61-7a1d-4bb8-9a51-2f5e8f9c1a00' }],
  ])('rejects the unknown field %s so creation cannot assign or skip states', (_label, extra) => {
    expect(createBookingRequestSchema.safeParse({ ...validBooking, ...extra }).success).toBe(false);
  });
});

describe('listBookingsQuerySchema', () => {
  it('applies defaults', () => {
    expect(listBookingsQuerySchema.parse({})).toEqual({ page: 1, limit: 20 });
  });

  it('parses filters and pagination from query-string values', () => {
    expect(
      listBookingsQuerySchema.parse({
        status: 'COMPLETED',
        priority: 'URGENT',
        page: '3',
        limit: '50',
      }),
    ).toEqual({ status: 'COMPLETED', priority: 'URGENT', page: 3, limit: 50 });
  });

  it.each([
    ['page 0', { page: '0' }],
    ['negative page', { page: '-1' }],
    ['fractional page', { page: '1.5' }],
    ['non-numeric limit', { limit: 'ten' }],
    ['limit above 100', { limit: '101' }],
    ['limit 0', { limit: '0' }],
    ['unknown status', { status: 'LOST' }],
    ['lowercase status', { status: 'requested' }],
    ['repeated status', { status: ['REQUESTED', 'ASSIGNED'] }],
    ['unknown parameter', { sort: 'createdAt' }],
  ])('rejects %s', (_label, query) => {
    expect(listBookingsQuerySchema.safeParse(query).success).toBe(false);
  });
});

describe('route parameter and action schemas', () => {
  it('requires a UUID booking id', () => {
    expect(bookingIdParamsSchema.safeParse({ id: 'not-a-uuid' }).success).toBe(false);
    expect(
      bookingIdParamsSchema.safeParse({ id: '7f9c2f61-7a1d-4bb8-9a51-2f5e8f9c1a00' }).success,
    ).toBe(true);
  });

  it('accepts an empty assign body, which requests automatic dispatch', () => {
    expect(assignBookingRequestSchema.parse({})).toEqual({});
  });

  it('accepts an explicit UUID ambulanceId for a dispatcher-selected ambulance', () => {
    const ambulanceId = '7f9c2f61-7a1d-4bb8-9a51-2f5e8f9c1a00';
    expect(assignBookingRequestSchema.parse({ ambulanceId })).toEqual({ ambulanceId });
  });

  it.each([
    ['a non-UUID ambulanceId', { ambulanceId: 'abc' }],
    ['a null ambulanceId', { ambulanceId: null }],
    ['an empty ambulanceId', { ambulanceId: '' }],
    ['extra fields', { ambulanceId: '7f9c2f61-7a1d-4bb8-9a51-2f5e8f9c1a00', force: true }],
    ['an attempt to choose the ambulance type', { type: 'BLS' }],
  ])('rejects an assign body with %s', (_label, body) => {
    expect(assignBookingRequestSchema.safeParse(body).success).toBe(false);
  });

  it.each(['EN_ROUTE', 'AT_PICKUP', 'TO_HOSPITAL', 'COMPLETED', 'CANCELLED'])(
    'accepts status update target %s',
    (status) => {
      expect(updateBookingStatusRequestSchema.safeParse({ status }).success).toBe(true);
    },
  );

  it.each(['ASSIGNED', 'REQUESTED', 'DONE'])('rejects status update target %s', (status) => {
    expect(updateBookingStatusRequestSchema.safeParse({ status }).success).toBe(false);
  });
});

describe('listBookingsQuerySchema bounds', () => {
  it('accepts the largest allowed page and page size', () => {
    expect(
      listBookingsQuerySchema.parse({ page: String(MAX_PAGE), limit: String(MAX_PAGE_SIZE) }),
    ).toEqual({
      page: MAX_PAGE,
      limit: MAX_PAGE_SIZE,
    });
  });

  it('keeps the largest possible offset small', () => {
    expect((MAX_PAGE - 1) * MAX_PAGE_SIZE).toBeLessThan(1_000_000);
  });

  it.each([
    ['one past the maximum page', { page: String(MAX_PAGE + 1) }],
    ['a 32-bit overflow page', { page: '2147483648' }],
    ['an unsafe-integer page', { page: '9007199254740993' }],
    ['a 30-digit page', { page: '9'.repeat(30) }],
    ['a page with leading zeros beyond the length cap', { page: '000000001' }],
    ['an exponent page', { page: '1e3' }],
    ['a hexadecimal page', { page: '0x10' }],
    ['a page with a plus sign', { page: '+5' }],
    ['a page with whitespace', { page: ' 5' }],
    ['a decimal page', { page: '2.0' }],
    ['an empty page', { page: '' }],
    ['a 30-digit limit', { limit: '9'.repeat(30) }],
    ['an exponent limit', { limit: '1e2' }],
  ])('rejects %s', (_label, query) => {
    expect(listBookingsQuerySchema.safeParse(query).success).toBe(false);
  });
});
