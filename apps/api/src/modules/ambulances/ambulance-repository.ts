import type { Ambulance } from '../../generated/prisma/client.js';
import type { DatabaseClient } from '../../infrastructure/database/unit-of-work.js';

export type AmbulanceRecord = Pick<
  Ambulance,
  'id' | 'vehicleNumber' | 'callSign' | 'type' | 'status' | 'latitude' | 'longitude'
>;

export interface AmbulanceRepository {
  /** The whole fleet, ordered by vehicle number (then id) for stable output. */
  listAll(): Promise<AmbulanceRecord[]>;
  findById(id: string): Promise<AmbulanceRecord | null>;
  /** Marks the ambulance BUSY only if it is currently AVAILABLE. Returns whether it changed. */
  markBusyIfAvailable(id: string, now: Date): Promise<boolean>;
  markAvailable(id: string, now: Date): Promise<void>;
}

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
  };
}
