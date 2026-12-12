import type { ApiErrorCode } from '@rapid-dispatch/contracts';

/** An expected failure with a stable code and HTTP status, safe to show to clients. */
export class AppError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly details: unknown;

  constructor(status: number, code: ApiErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function bookingNotFound(): AppError {
  return new AppError(404, 'BOOKING_NOT_FOUND', 'Booking not found.');
}

export function ambulanceNotFound(): AppError {
  return new AppError(404, 'AMBULANCE_NOT_FOUND', 'Ambulance not found.');
}
