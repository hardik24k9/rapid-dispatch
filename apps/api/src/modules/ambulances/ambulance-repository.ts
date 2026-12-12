import type { AmbulanceStatus, AmbulanceType, Coordinates } from '@rapid-dispatch/contracts';

import { Prisma, type Ambulance } from '../../generated/prisma/client.js';
import type { DatabaseClient } from '../../infrastructure/database/unit-of-work.js';

export type AmbulanceRecord = Pick<
  Ambulance,
  'id' | 'vehicleNumber' | 'callSign' | 'type' | 'status' | 'latitude' | 'longitude'
>;

export interface LockedAmbulance {
  id: string;
  type: AmbulanceType;
  status: AmbulanceStatus;
}

export interface NearestAmbulance {
  id: string;
  type: AmbulanceType;
  distanceMeters: number;
}

export interface NearestAmbulanceQuery {
  /** Only consider this type. Omit to consider every type. */
  type?: AmbulanceType;
  /** Among all types, rank ALS before BLS and only then by distance. Ignored when `type` is set. */
  preferAls?: boolean;
}

export interface AmbulanceRepository {
  /** The whole fleet, ordered by vehicle number (then id) for stable output. */
  listAll(): Promise<AmbulanceRecord[]>;
  findById(id: string): Promise<AmbulanceRecord | null>;
  /** Marks the ambulance BUSY only if it is currently AVAILABLE. Returns whether it changed. */
  markBusyIfAvailable(id: string, now: Date): Promise<boolean>;
  markAvailable(id: string, now: Date): Promise<void>;

  /**
   * Locks one ambulance row (SELECT ... FOR UPDATE), waiting at most the transaction's
   * lock_timeout. Returns null when it does not exist.
   */
  lockById(id: string): Promise<LockedAmbulance | null>;
  /**
   * Locks and returns the nearest AVAILABLE ambulance that no other transaction has locked
   * (FOR UPDATE SKIP LOCKED), by great-circle distance, then id. Null when every AVAILABLE
   * candidate is missing or locked.
   */
  lockNearestAvailable(
    origin: Coordinates,
    query?: NearestAmbulanceQuery,
  ): Promise<NearestAmbulance | null>;
  /**
   * Whether any ambulance is AVAILABLE in committed state, optionally of one type. Takes no
   * locks, so rows locked by in-flight transactions still count until those commit.
   */
  hasAvailable(type?: AmbulanceType): Promise<boolean>;
}

/** Mean Earth radius in metres, as used by the Haversine formula. */
export const EARTH_RADIUS_METERS = 6_371_000;

const ambulanceFields = {
  id: true,
  vehicleNumber: true,
  callSign: true,
  type: true,
  status: true,
  latitude: true,
  longitude: true,
} as const;

export function createAmbulanceRepository(db: DatabaseClient): AmbulanceRepository {
  return {
    listAll: () =>
      db.ambulance.findMany({
        select: ambulanceFields,
        orderBy: [{ vehicleNumber: 'asc' }, { id: 'asc' }],
      }),

    findById: (id) => db.ambulance.findUnique({ where: { id }, select: ambulanceFields }),

    markBusyIfAvailable: async (id, now) => {
      const { count } = await db.ambulance.updateMany({
        where: { id, status: 'AVAILABLE' },
        data: { status: 'BUSY', updatedAt: now },
      });
      return count === 1;
    },

    markAvailable: async (id, now) => {
      await db.ambulance.update({ where: { id }, data: { status: 'AVAILABLE', updatedAt: now } });
    },

    lockById: async (id) => {
      const rows = await db.$queryRaw<LockedAmbulance[]>`
        SELECT id, type, status
          FROM ambulance
         WHERE id = ${id}::uuid
           FOR UPDATE`;
      return rows[0] ?? null;
    },

    lockNearestAvailable: async (origin, query = {}) => {
      // Fixed SQL fragments chosen in code; every value is a bound parameter.
      const typeFilter =
        query.type === undefined
          ? Prisma.empty
          : Prisma.sql`AND type = ${query.type}::ambulance_type`;
      const alsFirst =
        query.type === undefined && query.preferAls === true
          ? Prisma.sql`CASE WHEN type = 'ALS' THEN 0 ELSE 1 END,`
          : Prisma.empty;
      const rows = await db.$queryRaw<NearestAmbulance[]>`
        SELECT id, type, ${haversineMeters(origin)} AS "distanceMeters"
          FROM ambulance
         WHERE status = 'AVAILABLE' ${typeFilter}
         ORDER BY ${alsFirst} "distanceMeters" ASC, id ASC
         LIMIT 1
           FOR UPDATE SKIP LOCKED`;
      return rows[0] ?? null;
    },

    hasAvailable: async (type) => {
      const count = await db.ambulance.count({
        where: { status: 'AVAILABLE', ...(type === undefined ? {} : { type }) },
        take: 1,
      });
      return count > 0;
    },
  };
}

/**
 * Great-circle distance in metres from `origin` to each row's (latitude, longitude), using the
 * Haversine formula. least(1, ...) guards asin against rounding just above 1.
 */
function haversineMeters(origin: Coordinates): Prisma.Sql {
  return Prisma.sql`(
    2 * ${EARTH_RADIUS_METERS}::double precision * asin(least(1, sqrt(
      power(sin(radians(latitude - ${origin.latitude}::double precision) / 2), 2)
      + cos(radians(${origin.latitude}::double precision)) * cos(radians(latitude))
        * power(sin(radians(longitude - ${origin.longitude}::double precision) / 2), 2)
    )))
  )`;
}
