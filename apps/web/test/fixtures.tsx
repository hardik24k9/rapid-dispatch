import type {
  AmbulanceResponse,
  BookingDetailResponse,
  BookingListResponse,
  BookingResponse,
  BookingStatusHistoryEntry,
} from '@rapid-dispatch/contracts';
import { render, type RenderResult } from '@testing-library/react';
import type { ReactElement } from 'react';
import { vi, type Mock } from 'vitest';

import type { ApiClient } from '../src/lib/api/api-client';
import { ApiClientProvider } from '../src/lib/api/api-context';
import { ApiError } from '../src/lib/api/errors';

/** Synthetic data only. */
let sequence = 0;
export function uuid(): string {
  sequence += 1;
  return `00000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`;
}

export function makeBooking(overrides: Partial<BookingResponse> = {}): BookingResponse {
  return {
    id: uuid(),
    patientName: 'Synthetic Patient',
    patientPhone: '+91 90000 11111',
    pickupLatitude: 17.4375,
    pickupLongitude: 78.4482,
    destinationHospital: 'Synthetic General Hospital',
    priority: 'NORMAL',
    status: 'REQUESTED',
    ambulance: null,
    assignedAt: null,
    completedAt: null,
    cancelledAt: null,
    createdAt: '2026-12-12T09:00:00.000Z',
    updatedAt: '2026-12-12T09:00:00.000Z',
    ...overrides,
  };
}

export function historyEntry(
  fromStatus: BookingStatusHistoryEntry['fromStatus'],
  toStatus: BookingStatusHistoryEntry['toStatus'],
  changedAt: string,
): BookingStatusHistoryEntry {
  return { id: uuid(), fromStatus, toStatus, changedAt };
}

export function makeDetail(overrides: Partial<BookingDetailResponse> = {}): BookingDetailResponse {
  const booking = makeBooking(overrides);
  return {
    ...booking,
    statusHistory: overrides.statusHistory ?? [historyEntry(null, 'REQUESTED', booking.createdAt)],
  };
}

export function makeAmbulance(overrides: Partial<AmbulanceResponse> = {}): AmbulanceResponse {
  return {
    id: uuid(),
    vehicleNumber: 'TS09DM0001',
    callSign: 'DEMO-1',
    type: 'ALS',
    status: 'AVAILABLE',
    latitude: 17.4447,
    longitude: 78.4664,
    ...overrides,
  };
}

export function listResponse(
  bookings: BookingResponse[],
  total = bookings.length,
): BookingListResponse {
  return {
    data: bookings,
    meta: { page: 1, limit: 100, total, totalPages: total === 0 ? 0 : Math.ceil(total / 100) },
  };
}

export type MockApiClient = { [K in keyof ApiClient]: Mock<ApiClient[K]> };

export function createMockClient(): MockApiClient {
  return {
    listBookings: vi.fn<ApiClient['listBookings']>().mockResolvedValue(listResponse([])),
    countBookings: vi.fn<ApiClient['countBookings']>().mockResolvedValue(0),
    getBooking: vi.fn<ApiClient['getBooking']>().mockResolvedValue(makeDetail()),
    createBooking: vi.fn<ApiClient['createBooking']>().mockResolvedValue(makeDetail()),
    assignBooking: vi.fn<ApiClient['assignBooking']>().mockResolvedValue(makeDetail()),
    updateBookingStatus: vi.fn<ApiClient['updateBookingStatus']>().mockResolvedValue(makeDetail()),
    listAmbulances: vi.fn<ApiClient['listAmbulances']>().mockResolvedValue([]),
  };
}

export function renderWithClient(ui: ReactElement, client: ApiClient): RenderResult {
  return render(<ApiClientProvider client={client}>{ui}</ApiClientProvider>);
}

export function conflict(
  code:
    | 'INVALID_STATUS_TRANSITION'
    | 'BOOKING_NOT_ASSIGNABLE'
    | 'NO_AMBULANCE_AVAILABLE'
    | 'ASSIGNMENT_CONTENDED'
    | 'AMBULANCE_NOT_AVAILABLE'
    | 'ALS_REQUIRED',
): ApiError {
  return new ApiError('http', `HTTP 409 ${code}`, { status: 409, code });
}

export function networkError(): ApiError {
  return new ApiError('network', 'The API could not be reached.');
}

/** Returns the value, or fails the test if it is missing. */
export function must<T>(value: T | null | undefined, what = 'value'): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${what} to exist.`);
  }
  return value;
}
