import { z } from 'zod';

import { STATUS_UPDATE_TARGETS } from '../booking-transitions.js';
import { LATITUDE_RANGE, LONGITUDE_RANGE } from '../coordinates.js';
import { BOOKING_PRIORITIES, BOOKING_STATUSES } from '../enums.js';
import { ambulanceSummarySchema } from './ambulances.js';
import {
  DEFAULT_PAGE_SIZE,
  MAX_PAGE,
  MAX_PAGE_SIZE,
  isoTimestampSchema,
  paginationMetaSchema,
  uuidSchema,
} from './common.js';

export const PATIENT_NAME_MAX_LENGTH = 100;
export const PATIENT_PHONE_MAX_LENGTH = 20;
export const DESTINATION_HOSPITAL_MAX_LENGTH = 150;

const latitudeSchema = z.number().min(LATITUDE_RANGE.min).max(LATITUDE_RANGE.max);
const longitudeSchema = z.number().min(LONGITUDE_RANGE.min).max(LONGITUDE_RANGE.max);

function requiredText(maxLength: number) {
  return z.string().trim().min(1, 'Must not be empty').max(maxLength);
}

/** Digits with an optional leading "+", allowing spaces or hyphens between digits. */
const PHONE_PATTERN = /^\+?\d(?:[\d -]*\d)?$/;

const patientPhoneSchema = requiredText(PATIENT_PHONE_MAX_LENGTH)
  .regex(PHONE_PATTERN, 'Must be a phone number')
  .refine((value) => value.replace(/\D/g, '').length >= 7, 'Must contain at least 7 digits');

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

/** POST /bookings. Unknown fields (for example `status` or `ambulanceId`) are rejected. */
export const createBookingRequestSchema = z.strictObject({
  patientName: requiredText(PATIENT_NAME_MAX_LENGTH),
  patientPhone: patientPhoneSchema,
  pickupLatitude: latitudeSchema,
  pickupLongitude: longitudeSchema,
  destinationHospital: requiredText(DESTINATION_HOSPITAL_MAX_LENGTH),
  priority: z.enum(BOOKING_PRIORITIES),
});
export type CreateBookingRequest = z.infer<typeof createBookingRequestSchema>;

/**
 * Positive whole number sent as a query-string value, between 1 and `max`.
 * Only plain digit strings of a bounded length are converted, so values such as
 * "1e3", "0x10" or a 30-digit number are rejected before any numeric conversion.
 */
function boundedPositiveIntegerQuery(defaultValue: number, max: number) {
  const maxDigits = String(max).length;
  return z
    .string()
    .regex(
      new RegExp(`^\\d{1,${String(maxDigits)}}$`),
      `Must be a whole number from 1 to ${String(max)}`,
    )
    .transform(Number)
    .pipe(z.number().int().min(1).max(max))
    .optional()
    .transform((value) => value ?? defaultValue);
}

/**
 * GET /bookings query. Without `status`, terminal bookings (COMPLETED, CANCELLED) are excluded;
 * an explicit `status` may name any status, including terminal ones.
 */
export const listBookingsQuerySchema = z.strictObject({
  status: z.enum(BOOKING_STATUSES).optional(),
  priority: z.enum(BOOKING_PRIORITIES).optional(),
  page: boundedPositiveIntegerQuery(1, MAX_PAGE),
  limit: boundedPositiveIntegerQuery(DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE),
});
export type ListBookingsQuery = z.infer<typeof listBookingsQuerySchema>;

export const bookingIdParamsSchema = z.strictObject({ id: uuidSchema });
export type BookingIdParams = z.infer<typeof bookingIdParamsSchema>;

/**
 * POST /bookings/:id/assign.
 *
 * - Without `ambulanceId` (empty body or `{}`): automatic dispatch picks the nearest eligible
 *   AVAILABLE ambulance; CRITICAL bookings get the nearest ALS whenever one is available.
 * - With `ambulanceId`: the dispatcher's choice is used, subject to the same safety rules
 *   (the ambulance must be AVAILABLE, and a CRITICAL booking cannot be given a BLS ambulance
 *   while any ALS ambulance is AVAILABLE).
 *
 * Requests that already send `ambulanceId` behave as before, apart from that ALS rule.
 */
export const assignBookingRequestSchema = z.strictObject({ ambulanceId: uuidSchema.optional() });
export type AssignBookingRequest = z.infer<typeof assignBookingRequestSchema>;

/** PATCH /bookings/:id/status. ASSIGNED is not accepted here; use the assign endpoint. */
export const updateBookingStatusRequestSchema = z.strictObject({
  status: z.enum(STATUS_UPDATE_TARGETS),
});
export type UpdateBookingStatusRequest = z.infer<typeof updateBookingStatusRequestSchema>;

// ---------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------

export const bookingSchema = z.object({
  id: uuidSchema,
  patientName: z.string(),
  patientPhone: z.string(),
  pickupLatitude: z.number(),
  pickupLongitude: z.number(),
  destinationHospital: z.string(),
  priority: z.enum(BOOKING_PRIORITIES),
  status: z.enum(BOOKING_STATUSES),
  ambulance: ambulanceSummarySchema.nullable(),
  assignedAt: isoTimestampSchema.nullable(),
  completedAt: isoTimestampSchema.nullable(),
  cancelledAt: isoTimestampSchema.nullable(),
  createdAt: isoTimestampSchema,
  updatedAt: isoTimestampSchema,
});
export type BookingResponse = z.infer<typeof bookingSchema>;

export const bookingStatusHistoryEntrySchema = z.object({
  id: uuidSchema,
  fromStatus: z.enum(BOOKING_STATUSES).nullable(),
  toStatus: z.enum(BOOKING_STATUSES),
  changedAt: isoTimestampSchema,
});
export type BookingStatusHistoryEntry = z.infer<typeof bookingStatusHistoryEntrySchema>;

export const bookingDetailSchema = bookingSchema.extend({
  statusHistory: z.array(bookingStatusHistoryEntrySchema),
});
export type BookingDetailResponse = z.infer<typeof bookingDetailSchema>;

// Response envelopes -----------------------------------------------------------

export const bookingListResponseSchema = z.object({
  data: z.array(bookingSchema),
  meta: paginationMetaSchema,
});
export type BookingListResponse = z.infer<typeof bookingListResponseSchema>;

export const bookingDetailResponseSchema = z.object({ data: bookingDetailSchema });
export type BookingDetailEnvelope = z.infer<typeof bookingDetailResponseSchema>;
