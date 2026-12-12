import type {
  BookingDetailResponse,
  BookingResponse,
  BookingStatusHistoryEntry,
} from '@rapid-dispatch/contracts';

import type { BookingStatusHistory } from '../../generated/prisma/client.js';
import { toAmbulanceSummary } from '../ambulances/ambulance-mapper.js';
import type { BookingDetailRecord, BookingRecord } from './infrastructure/booking-repository.js';

function toIso(value: Date | null): string | null {
  return value === null ? null : value.toISOString();
}

export function toBookingResponse(booking: BookingRecord): BookingResponse {
  return {
    id: booking.id,
    patientName: booking.patientName,
    patientPhone: booking.patientPhone,
    pickupLatitude: booking.pickupLatitude,
    pickupLongitude: booking.pickupLongitude,
    destinationHospital: booking.destinationHospital,
    priority: booking.priority,
    status: booking.status,
    ambulance: booking.ambulance === null ? null : toAmbulanceSummary(booking.ambulance),
    assignedAt: toIso(booking.assignedAt),
    completedAt: toIso(booking.completedAt),
    cancelledAt: toIso(booking.cancelledAt),
    createdAt: booking.createdAt.toISOString(),
    updatedAt: booking.updatedAt.toISOString(),
  };
}

function toHistoryEntry(entry: BookingStatusHistory): BookingStatusHistoryEntry {
  return {
    id: entry.id,
    fromStatus: entry.fromStatus,
    toStatus: entry.toStatus,
    changedAt: entry.changedAt.toISOString(),
  };
}

export function toBookingDetailResponse(booking: BookingDetailRecord): BookingDetailResponse {
  return {
    ...toBookingResponse(booking),
    statusHistory: booking.statusHistory.map(toHistoryEntry),
  };
}
