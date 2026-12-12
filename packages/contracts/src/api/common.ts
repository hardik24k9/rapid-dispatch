import { z } from 'zod';

/** Stable, machine-readable error codes returned by the API. */
export const API_ERROR_CODES = [
  'VALIDATION_ERROR',
  'MALFORMED_JSON',
  'PAYLOAD_TOO_LARGE',
  'ROUTE_NOT_FOUND',
  'BOOKING_NOT_FOUND',
  'AMBULANCE_NOT_FOUND',
  'BOOKING_NOT_ASSIGNABLE',
  'AMBULANCE_NOT_AVAILABLE',
  /** Automatic dispatch found no AVAILABLE ambulance. Retry once one is released. */
  'NO_AMBULANCE_AVAILABLE',
  /** A suitable ambulance or the booking is briefly locked by another request. Safe to retry. */
  'ASSIGNMENT_CONTENDED',
  /** A CRITICAL booking was manually given a BLS ambulance while an ALS ambulance is AVAILABLE. */
  'ALS_REQUIRED',
  'INVALID_STATUS_TRANSITION',
  'CONFLICT',
  'RATE_LIMITED',
  'INTERNAL_ERROR',
] as const;
export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

export const validationIssueSchema = z.object({
  /** Dotted path to the offending field, e.g. "pickupLatitude" or "query.limit". */
  path: z.string(),
  message: z.string(),
});
export type ValidationIssue = z.infer<typeof validationIssueSchema>;

export const apiErrorResponseSchema = z.object({
  error: z.object({
    code: z.enum(API_ERROR_CODES),
    message: z.string(),
    details: z.unknown().optional(),
  }),
});
export type ApiErrorResponse = z.infer<typeof apiErrorResponseSchema>;

export const paginationMetaSchema = z.object({
  page: z.number().int().min(1),
  limit: z.number().int().min(1),
  total: z.number().int().min(0),
  totalPages: z.number().int().min(0),
});
export type PaginationMeta = z.infer<typeof paginationMetaSchema>;

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;
/**
 * Highest page number accepted. With MAX_PAGE_SIZE this caps the database offset at
 * 999,900 rows, so a request can never ask the database to skip an unbounded number of rows.
 */
export const MAX_PAGE = 10_000;

/** ISO-8601 timestamp with offset, as produced by Date.prototype.toISOString. */
export const isoTimestampSchema = z.iso.datetime({ offset: true });

export const uuidSchema = z.uuid();
