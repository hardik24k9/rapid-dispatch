import {
  ambulanceListResponseSchema,
  apiErrorResponseSchema,
  bookingDetailResponseSchema,
  bookingListResponseSchema,
  validationIssueSchema,
  type AmbulanceResponse,
  type BookingDetailResponse,
  type BookingListResponse,
  type BookingPriority,
  type BookingStatus,
  type CreateBookingRequest,
  type StatusUpdateTarget,
  type ValidationIssue,
} from '@rapid-dispatch/contracts';

import { ApiError } from './errors';

/** Query for GET /bookings. Without `status`, the API returns active bookings only. */
export interface BookingListQuery {
  status?: BookingStatus;
  priority?: BookingPriority;
  page?: number;
  limit?: number;
}

export interface ApiClient {
  listBookings(query?: BookingListQuery, signal?: AbortSignal): Promise<BookingListResponse>;
  /**
   * How many bookings match `query`, from the server's total (GET /bookings with limit=1), so
   * counts are exact however many bookings exist.
   */
  countBookings(
    query: Pick<BookingListQuery, 'status' | 'priority'>,
    signal?: AbortSignal,
  ): Promise<number>;
  getBooking(id: string, signal?: AbortSignal): Promise<BookingDetailResponse>;
  createBooking(input: CreateBookingRequest): Promise<BookingDetailResponse>;
  /**
   * Assigns an ambulance. Without `ambulanceId` the API chooses the nearest eligible one; with
   * it, the dispatcher's choice is used (the API still enforces availability and the ALS rule).
   */
  assignBooking(id: string, ambulanceId?: string): Promise<BookingDetailResponse>;
  updateBookingStatus(id: string, status: StatusUpdateTarget): Promise<BookingDetailResponse>;
  listAmbulances(signal?: AbortSignal): Promise<AmbulanceResponse[]>;
}

export type FetchFunction = (input: string, init: RequestInit) => Promise<Response>;

export interface ApiClientOptions {
  /** Prefix for every request path, for example "/api". */
  baseUrl: string;
  /** Replaces the browser's fetch. Used by tests. */
  fetch?: FetchFunction;
}

/** Any schema with Zod's safeParse; the client never needs more than this. */
interface ResponseSchema<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
}

interface RequestOptions {
  body?: unknown;
  signal?: AbortSignal | undefined;
}

type JsonBody = { ok: true; value: unknown } | { ok: false };

/**
 * The only place that talks to the API. Every response is checked against the shared
 * contracts, and every failure becomes an ApiError. Nothing here logs or stores data.
 */
export function createApiClient(options: ApiClientOptions): ApiClient {
  const baseUrl = options.baseUrl.replace(/\/+$/, '');
  const fetchImpl: FetchFunction =
    options.fetch ?? ((input, init) => globalThis.fetch(input, init));

  async function request<T>(
    method: 'GET' | 'POST' | 'PATCH',
    path: string,
    schema: ResponseSchema<T>,
    { body, signal }: RequestOptions = {},
  ): Promise<T> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    const init: RequestInit = { method, headers, credentials: 'same-origin', cache: 'no-store' };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    if (signal !== undefined) {
      init.signal = signal;
    }

    let response: Response;
    try {
      response = await fetchImpl(`${baseUrl}${path}`, init);
    } catch {
      throw signal?.aborted === true
        ? new ApiError('aborted', 'The request was aborted.')
        : new ApiError('network', 'The API could not be reached.');
    }

    const payload = await readJsonBody(response, signal);
    if (!response.ok) {
      throw toHttpError(response, payload);
    }
    if (!payload.ok) {
      throw new ApiError('invalid-response', 'The response was not JSON.', {
        status: response.status,
      });
    }
    const parsed = schema.safeParse(payload.value);
    if (!parsed.success) {
      throw new ApiError('invalid-response', 'The response did not match the expected format.', {
        status: response.status,
      });
    }
    return parsed.data;
  }

  return {
    listBookings: (query = {}, signal) =>
      request('GET', `/bookings${toQueryString(query)}`, bookingListResponseSchema, { signal }),
    countBookings: async (query, signal) =>
      (
        await request(
          'GET',
          `/bookings${toQueryString({ ...query, limit: 1 })}`,
          bookingListResponseSchema,
          { signal },
        )
      ).meta.total,
    getBooking: async (id, signal) =>
      (
        await request('GET', `/bookings/${encodeURIComponent(id)}`, bookingDetailResponseSchema, {
          signal,
        })
      ).data,
    createBooking: async (input) =>
      (await request('POST', '/bookings', bookingDetailResponseSchema, { body: input })).data,
    assignBooking: async (id, ambulanceId) =>
      (
        await request(
          'POST',
          `/bookings/${encodeURIComponent(id)}/assign`,
          bookingDetailResponseSchema,
          { body: ambulanceId === undefined ? {} : { ambulanceId } },
        )
      ).data,
    updateBookingStatus: async (id, status) =>
      (
        await request(
          'PATCH',
          `/bookings/${encodeURIComponent(id)}/status`,
          bookingDetailResponseSchema,
          { body: { status } },
        )
      ).data,
    listAmbulances: async (signal) =>
      (await request('GET', '/ambulances', ambulanceListResponseSchema, { signal })).data,
  };
}

function toQueryString(query: BookingListQuery): string {
  const params = new URLSearchParams();
  if (query.status !== undefined) params.set('status', query.status);
  if (query.priority !== undefined) params.set('priority', query.priority);
  if (query.page !== undefined) params.set('page', String(query.page));
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  const text = params.toString();
  return text === '' ? '' : `?${text}`;
}

async function readJsonBody(
  response: Response,
  signal: AbortSignal | undefined,
): Promise<JsonBody> {
  const contentType = response.headers.get('Content-Type') ?? '';
  let text: string;
  try {
    text = await response.text();
  } catch {
    if (signal?.aborted === true) {
      throw new ApiError('aborted', 'The request was aborted.');
    }
    throw new ApiError('network', 'The response could not be read.');
  }
  if (!/\bapplication\/(?:[\w.+-]+\+)?json\b/i.test(contentType)) {
    return { ok: false };
  }
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
}

function toHttpError(response: Response, payload: JsonBody): ApiError {
  const retryAfter = Number.parseInt(response.headers.get('Retry-After') ?? '', 10);
  const retry = Number.isFinite(retryAfter) ? { retryAfterSeconds: retryAfter } : {};
  const envelope = payload.ok ? apiErrorResponseSchema.safeParse(payload.value) : null;
  if (envelope?.success !== true) {
    return new ApiError('http', `HTTP ${String(response.status)}`, {
      status: response.status,
      ...retry,
    });
  }
  const { code, details } = envelope.data.error;
  return new ApiError('http', `HTTP ${String(response.status)} ${code}`, {
    status: response.status,
    code,
    issues: readIssues(details),
    ...retry,
  });
}

function readIssues(details: unknown): ValidationIssue[] {
  if (typeof details !== 'object' || details === null || !('issues' in details)) {
    return [];
  }
  const { issues } = details;
  if (!Array.isArray(issues)) {
    return [];
  }
  return issues.flatMap((issue: unknown) => {
    const parsed = validationIssueSchema.safeParse(issue);
    return parsed.success ? [parsed.data] : [];
  });
}
