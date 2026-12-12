import type { ApiErrorCode, ValidationIssue } from '@rapid-dispatch/contracts';

/**
 * - `http`: the API answered with an error status.
 * - `network`: the API could not be reached.
 * - `invalid-response`: the API answered, but not with the agreed JSON envelope.
 * - `aborted`: the request was cancelled by the dashboard (for example on unmount).
 */
export type ApiErrorKind = 'http' | 'network' | 'invalid-response' | 'aborted';

export interface ApiErrorInit {
  status?: number;
  code?: ApiErrorCode;
  issues?: readonly ValidationIssue[];
  retryAfterSeconds?: number;
}

/** The single error type the API client throws. Never carries request or response bodies. */
export class ApiError extends Error {
  override readonly name = 'ApiError';
  readonly status: number | null;
  readonly code: ApiErrorCode | null;
  readonly issues: readonly ValidationIssue[];
  readonly retryAfterSeconds: number | null;

  constructor(
    readonly kind: ApiErrorKind,
    message: string,
    init: ApiErrorInit = {},
  ) {
    super(message);
    this.status = init.status ?? null;
    this.code = init.code ?? null;
    this.issues = init.issues ?? [];
    this.retryAfterSeconds = init.retryAfterSeconds ?? null;
  }

  /** HTTP 409: the booking or fleet changed underneath the request. */
  get isConflict(): boolean {
    return this.kind === 'http' && this.status === 409;
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

export function isAbortedRequest(error: unknown): boolean {
  return isApiError(error) && error.kind === 'aborted';
}

const CODE_MESSAGES: Partial<Record<ApiErrorCode, string>> = {
  NO_AMBULANCE_AVAILABLE:
    'No ambulance is available right now. Assign again once a vehicle is released.',
  ASSIGNMENT_CONTENDED:
    'Another assignment is in progress for this booking or a nearby vehicle. Try again in a moment.',
  BOOKING_NOT_ASSIGNABLE:
    'This booking can no longer be assigned. Its latest status is shown below.',
  AMBULANCE_NOT_AVAILABLE: 'That ambulance is no longer available.',
  ALS_REQUIRED: 'A critical booking needs an ALS ambulance while one is available.',
  INVALID_STATUS_TRANSITION:
    'That status change is no longer allowed. The latest booking details are shown below.',
  CONFLICT: 'The booking was being changed at the same time. The latest details are shown below.',
  BOOKING_NOT_FOUND: 'This booking could not be found.',
  RATE_LIMITED: 'Too many requests. Wait a moment and try again.',
  VALIDATION_ERROR: 'Some details are invalid. Check the highlighted fields.',
  PAYLOAD_TOO_LARGE: 'The request was too large.',
};

/**
 * A message for the dispatcher. Built from the error code and status only; server messages,
 * request bodies and patient details are never included.
 */
export function describeApiError(error: unknown): string {
  if (!isApiError(error)) {
    return 'Something went wrong. Please try again.';
  }
  switch (error.kind) {
    case 'network':
      return 'Cannot reach the dispatch API. Check that it is running, then retry.';
    case 'invalid-response':
      return 'The dispatch API sent an unexpected response. Please retry.';
    case 'aborted':
      return 'The request was cancelled.';
    case 'http': {
      const known = error.code === null ? undefined : CODE_MESSAGES[error.code];
      if (known !== undefined) {
        return known;
      }
      if (error.status !== null && error.status >= 500) {
        return 'The dispatch API hit an internal error. Please retry.';
      }
      return `The request failed (HTTP ${String(error.status ?? 'error')}).`;
    }
  }
}
