import {
  type BookingPriority,
  type BookingStatus,
  type CreateBookingRequest,
} from '@rapid-dispatch/contracts';

import type { Booking, BookingStatusHistory, Prisma } from '../../../generated/prisma/client.js';
import type { DatabaseClient } from '../../../infrastructure/database/unit-of-work.js';
import type { AmbulanceRecord } from '../../ambulances/ambulance-repository.js';

export type BookingRecord = Booking & {
  ambulance: Pick<AmbulanceRecord, 'id' | 'vehicleNumber' | 'callSign' | 'type'> | null;
};

export type BookingDetailRecord = BookingRecord & {
  statusHistory: BookingStatusHistory[];
};

export interface BookingListFilter {
  /** Statuses to include. */
  statuses: readonly BookingStatus[];
  priority?: BookingPriority;
}

export interface BookingPage {
  items: BookingRecord[];
  total: number;
}

/** Fields a status change may set alongside the new status. */
export interface BookingTransitionData {
  status: BookingStatus;
  ambulanceId?: string;
  assignedAt?: Date;
  completedAt?: Date;
  cancelledAt?: Date;
}

/** The fields assignment and status changes need, read while holding the booking's row lock. */
export interface LockedBooking {
  id: string;
  status: BookingStatus;
  priority: BookingPriority;
  ambulanceId: string | null;
  pickupLatitude: number;
  pickupLongitude: number;
}

export interface BookingRepository {
  create(input: CreateBookingRequest, now: Date): Promise<BookingRecord>;
  findById(id: string): Promise<BookingRecord | null>;
  /**
   * Locks the booking row (SELECT ... FOR UPDATE) for the rest of the transaction, waiting at
   * most the transaction's lock_timeout. Every assignment and status change takes this lock
   * first, before any ambulance lock. Returns null when the booking does not exist.
   */
  lockForUpdate(id: string): Promise<LockedBooking | null>;
  findDetailById(id: string): Promise<BookingDetailRecord | null>;
  /** One page ordered by priority (CRITICAL first), then oldest first, then id. */
  list(filter: BookingListFilter, offset: number, limit: number): Promise<BookingPage>;
  /**
   * Applies a status change only if the booking is still in `expectedStatus`.
   * Returns false when another request changed it first.
   */
  transition(
    id: string,
    expectedStatus: BookingStatus,
    data: BookingTransitionData,
    now: Date,
  ): Promise<boolean>;
  /** Records one transition and returns the new history entry's id. */
  appendHistory(
    bookingId: string,
    fromStatus: BookingStatus | null,
    toStatus: BookingStatus,
    at: Date,
  ): Promise<string>;
}

const withAmbulance = {
  ambulance: { select: { id: true, vehicleNumber: true, callSign: true, type: true } },
} as const;

/** PostgreSQL sorts the booking_priority enum in declaration order: CRITICAL, URGENT, NORMAL. */
const listOrder: Prisma.BookingOrderByWithRelationInput[] = [
  { priority: 'asc' },
  { createdAt: 'asc' },
  { id: 'asc' },
];

export function createBookingRepository(db: DatabaseClient): BookingRepository {
  return {
    create: (input, now) =>
      db.booking.create({
        data: {
          patientName: input.patientName,
          patientPhone: input.patientPhone,
          pickupLatitude: input.pickupLatitude,
          pickupLongitude: input.pickupLongitude,
          destinationHospital: input.destinationHospital,
          priority: input.priority,
          status: 'REQUESTED',
          createdAt: now,
          updatedAt: now,
        },
        include: withAmbulance,
      }),

    findById: (id) => db.booking.findUnique({ where: { id }, include: withAmbulance }),

    lockForUpdate: async (id) => {
      const rows = await db.$queryRaw<LockedBooking[]>`
        SELECT id,
               status,
               priority,
               ambulance_id AS "ambulanceId",
               pickup_latitude AS "pickupLatitude",
               pickup_longitude AS "pickupLongitude"
          FROM booking
         WHERE id = ${id}::uuid
           FOR UPDATE`;
      return rows[0] ?? null;
    },

    findDetailById: (id) =>
      db.booking.findUnique({
        where: { id },
        include: {
          ...withAmbulance,
          // Ties on changedAt (same millisecond) are ordered by toStatus: a booking only ever
          // moves forward through the booking_status enum, whose declaration order is the lifecycle.
          statusHistory: { orderBy: [{ changedAt: 'asc' }, { toStatus: 'asc' }] },
        },
      }),

    list: async (filter, offset, limit) => {
      const where: Prisma.BookingWhereInput = {
        status: { in: [...filter.statuses] },
        ...(filter.priority === undefined ? {} : { priority: filter.priority }),
      };
      // Sequential on purpose: inside a transaction both queries share one connection.
      const items = await db.booking.findMany({
        where,
        include: withAmbulance,
        orderBy: listOrder,
        skip: offset,
        take: limit,
      });
      const total = await db.booking.count({ where });
      return { items, total };
    },

    transition: async (id, expectedStatus, data, now) => {
      const { count } = await db.booking.updateMany({
        where: { id, status: expectedStatus },
        data: { ...data, updatedAt: now },
      });
      return count === 1;
    },

    appendHistory: async (bookingId, fromStatus, toStatus, at) => {
      const entry = await db.bookingStatusHistory.create({
        data: { bookingId, fromStatus, toStatus, changedAt: at },
        select: { id: true },
      });
      return entry.id;
    },
  };
}
