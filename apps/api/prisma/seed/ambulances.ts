import { normalizeVehicleNumber, type AmbulanceType } from '@rapid-dispatch/contracts';

import type { PrismaClient } from '../../src/generated/prisma/client.js';

export interface SeedAmbulance {
  readonly vehicleNumber: string;
  readonly callSign: string;
  readonly type: AmbulanceType;
  /** Hyderabad locality the ambulance is stationed in. For readability only; not stored. */
  readonly area: string;
  readonly latitude: number;
  readonly longitude: number;
}

/** Synthetic fleet: vehicle numbers and call signs are invented and do not identify real vehicles. */
export const SEED_AMBULANCES: readonly SeedAmbulance[] = [
  {
    vehicleNumber: 'TS09ZZ0001',
    callSign: 'ALS-01',
    type: 'ALS',
    area: 'Gachibowli',
    latitude: 17.4401,
    longitude: 78.3489,
  },
  {
    vehicleNumber: 'TS09ZZ0002',
    callSign: 'BLS-01',
    type: 'BLS',
    area: 'HITEC City',
    latitude: 17.4474,
    longitude: 78.3762,
  },
  {
    vehicleNumber: 'TS09ZZ0003',
    callSign: 'BLS-02',
    type: 'BLS',
    area: 'Kondapur',
    latitude: 17.4617,
    longitude: 78.3633,
  },
  {
    vehicleNumber: 'TS09ZZ0004',
    callSign: 'ALS-02',
    type: 'ALS',
    area: 'Kukatpally',
    latitude: 17.4849,
    longitude: 78.4138,
  },
  {
    vehicleNumber: 'TS09ZZ0005',
    callSign: 'BLS-03',
    type: 'BLS',
    area: 'Ameerpet',
    latitude: 17.4375,
    longitude: 78.4482,
  },
  {
    vehicleNumber: 'TS09ZZ0006',
    callSign: 'BLS-04',
    type: 'BLS',
    area: 'Begumpet',
    latitude: 17.4447,
    longitude: 78.4664,
  },
  {
    vehicleNumber: 'TS09ZZ0007',
    callSign: 'ALS-03',
    type: 'ALS',
    area: 'Banjara Hills',
    latitude: 17.4156,
    longitude: 78.4347,
  },
  {
    vehicleNumber: 'TS09ZZ0008',
    callSign: 'BLS-05',
    type: 'BLS',
    area: 'Mehdipatnam',
    latitude: 17.3916,
    longitude: 78.4398,
  },
  {
    vehicleNumber: 'TS09ZZ0009',
    callSign: 'ALS-04',
    type: 'ALS',
    area: 'Secunderabad',
    latitude: 17.4399,
    longitude: 78.4983,
  },
  {
    vehicleNumber: 'TS09ZZ0010',
    callSign: 'BLS-06',
    type: 'BLS',
    area: 'Uppal',
    latitude: 17.4058,
    longitude: 78.5591,
  },
  {
    vehicleNumber: 'TS09ZZ0011',
    callSign: 'BLS-07',
    type: 'BLS',
    area: 'Dilsukhnagar',
    latitude: 17.3687,
    longitude: 78.5247,
  },
  {
    vehicleNumber: 'TS09ZZ0012',
    callSign: 'ALS-05',
    type: 'ALS',
    area: 'LB Nagar',
    latitude: 17.3457,
    longitude: 78.5522,
  },
];

export interface SeedResult {
  readonly total: number;
  readonly als: number;
  readonly bls: number;
}

/**
 * Upserts the synthetic fleet keyed on vehicle number, so repeated runs never duplicate rows.
 * New ambulances start AVAILABLE. Existing rows keep their current status so that re-seeding
 * cannot break the link between a BUSY ambulance and its active booking.
 */
export async function seedAmbulances(prisma: PrismaClient): Promise<SeedResult> {
  for (const ambulance of SEED_AMBULANCES) {
    const vehicleNumber = normalizeVehicleNumber(ambulance.vehicleNumber);
    const details = {
      callSign: ambulance.callSign,
      type: ambulance.type,
      latitude: ambulance.latitude,
      longitude: ambulance.longitude,
    };
    await prisma.ambulance.upsert({
      where: { vehicleNumber },
      create: { vehicleNumber, status: 'AVAILABLE', ...details },
      update: details,
    });
  }

  const [total, als, bls] = await Promise.all([
    prisma.ambulance.count(),
    prisma.ambulance.count({ where: { type: 'ALS' } }),
    prisma.ambulance.count({ where: { type: 'BLS' } }),
  ]);
  return { total, als, bls };
}
