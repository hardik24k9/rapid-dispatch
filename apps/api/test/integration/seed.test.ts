import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { SEED_AMBULANCES, seedAmbulances } from '../../prisma/seed/ambulances.js';
import { createPrismaClient } from '../../src/infrastructure/database/prisma-client.js';
import { createTestPool, getTestDatabaseUrl, truncateAllTables } from './support/test-database.js';

const pool = createTestPool();
const prisma = createPrismaClient(getTestDatabaseUrl());

beforeEach(async () => {
  await truncateAllTables(pool);
});

afterAll(async () => {
  await prisma.$disconnect();
  await pool.end();
});

describe('ambulance seed', () => {
  it('defines 12 synthetic ambulances: 5 ALS and 7 BLS', () => {
    expect(SEED_AMBULANCES).toHaveLength(12);
    expect(SEED_AMBULANCES.filter((a) => a.type === 'ALS')).toHaveLength(5);
    expect(SEED_AMBULANCES.filter((a) => a.type === 'BLS')).toHaveLength(7);
    expect(new Set(SEED_AMBULANCES.map((a) => a.vehicleNumber)).size).toBe(12);
  });

  it('places every ambulance in the Hyderabad area', () => {
    for (const ambulance of SEED_AMBULANCES) {
      expect(ambulance.latitude, ambulance.area).toBeGreaterThan(17.2);
      expect(ambulance.latitude, ambulance.area).toBeLessThan(17.6);
      expect(ambulance.longitude, ambulance.area).toBeGreaterThan(78.2);
      expect(ambulance.longitude, ambulance.area).toBeLessThan(78.7);
    }
  });

  it('creates the fleet as AVAILABLE and creates no bookings', async () => {
    const result = await seedAmbulances(prisma);

    expect(result).toEqual({ total: 12, als: 5, bls: 7 });
    expect(await prisma.ambulance.count({ where: { status: 'AVAILABLE' } })).toBe(12);
    expect(await prisma.booking.count()).toBe(0);
    expect(await prisma.bookingStatusHistory.count()).toBe(0);
  });

  it('is idempotent: running it again creates no duplicates', async () => {
    await seedAmbulances(prisma);
    const before = await prisma.ambulance.findMany({ orderBy: { vehicleNumber: 'asc' } });

    const result = await seedAmbulances(prisma);
    const after = await prisma.ambulance.findMany({ orderBy: { vehicleNumber: 'asc' } });

    expect(result).toEqual({ total: 12, als: 5, bls: 7 });
    expect(after.map((a) => a.id)).toEqual(before.map((a) => a.id));
  });

  it('does not reset the status of an existing ambulance', async () => {
    await seedAmbulances(prisma);
    await prisma.ambulance.update({
      where: { vehicleNumber: 'TS09ZZ0001' },
      data: { status: 'BUSY' },
    });

    await seedAmbulances(prisma);

    const ambulance = await prisma.ambulance.findUniqueOrThrow({
      where: { vehicleNumber: 'TS09ZZ0001' },
    });
    expect(ambulance.status).toBe('BUSY');
  });
});
