import { ambulanceListResponseSchema } from '@rapid-dispatch/contracts';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { seedAmbulances } from '../../../prisma/seed/ambulances.js';
import { createBooking, createTestApplication } from '../support/api-test-app.js';
import { createTestPool, truncateAllTables } from '../support/test-database.js';

const pool = createTestPool();
const application = createTestApplication();
const { app } = application;

beforeEach(async () => {
  await truncateAllTables(pool);
});

afterAll(async () => {
  await application.close();
  await pool.end();
});

describe('GET /ambulances', () => {
  it('returns the fleet ordered by vehicle number with only public fields', async () => {
    await seedAmbulances(application.prisma);

    const response = await request(app).get('/ambulances').expect(200);
    const { data } = ambulanceListResponseSchema.parse(response.body);

    expect(data).toHaveLength(12);
    expect(data.map((ambulance) => ambulance.vehicleNumber)).toEqual(
      Array.from({ length: 12 }, (_, index) => `TS09ZZ${String(index + 1).padStart(4, '0')}`),
    );
    expect(data.filter((ambulance) => ambulance.type === 'ALS')).toHaveLength(5);
    expect(Object.keys(data[0] ?? {}).sort()).toEqual(
      ['callSign', 'id', 'latitude', 'longitude', 'status', 'type', 'vehicleNumber'].sort(),
    );
    expect(data[0]).toMatchObject({
      vehicleNumber: 'TS09ZZ0001',
      callSign: 'ALS-01',
      type: 'ALS',
      status: 'AVAILABLE',
    });
  });

  it('returns an empty list when there is no fleet', async () => {
    const response = await request(app).get('/ambulances').expect(200);
    expect(ambulanceListResponseSchema.parse(response.body).data).toEqual([]);
  });

  it('reflects an ambulance becoming BUSY after assignment', async () => {
    await seedAmbulances(application.prisma);
    const fleet = ambulanceListResponseSchema.parse(
      (await request(app).get('/ambulances')).body,
    ).data;
    const chosen = fleet[3];
    if (chosen === undefined) {
      throw new Error('Seeded fleet is missing.');
    }
    const bookingId = await createBooking(app);
    await request(app)
      .post(`/bookings/${bookingId}/assign`)
      .send({ ambulanceId: chosen.id })
      .expect(200);

    const after = ambulanceListResponseSchema.parse(
      (await request(app).get('/ambulances')).body,
    ).data;
    expect(after.find((ambulance) => ambulance.id === chosen.id)?.status).toBe('BUSY');
    expect(after.filter((ambulance) => ambulance.status === 'BUSY')).toHaveLength(1);
  });
});
