import {
  apiErrorResponseSchema,
  bookingDetailResponseSchema,
  type BookingPriority,
} from '@rapid-dispatch/contracts';
import request from 'supertest';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createRepositories } from '../../../src/infrastructure/database/repositories.js';
import { createBooking, createTestApplication, insertAmbulance } from '../support/api-test-app.js';
import {
  findDispatchStateProblems,
  haversineMeters,
  NO_PROBLEMS,
} from '../support/dispatch-support.js';
import { createTestPool, truncateAllTables } from '../support/test-database.js';

// Pickup in Ameerpet. Distances: Begumpet BLS ~2.1 km, Banjara Hills ALS ~2.8 km,
// Gachibowli ALS ~10.5 km, Uppal BLS ~12.1 km.
const PICKUP = { pickupLatitude: 17.4375, pickupLongitude: 78.4482 };
const BEGUMPET = { latitude: 17.4447, longitude: 78.4664 };
const BANJARA_HILLS = { latitude: 17.4156, longitude: 78.4347 };
const GACHIBOWLI = { latitude: 17.4401, longitude: 78.3489 };
const UPPAL = { latitude: 17.4058, longitude: 78.5591 };

const pool = createTestPool();
const application = createTestApplication({ dispatch: { sleep: () => Promise.resolve() } });
const { app, prisma } = application;

const failingApplication = createTestApplication({
  createRepositories: (db) => {
    const repositories = createRepositories(db);
    return {
      ...repositories,
      bookings: {
        ...repositories.bookings,
        appendHistory: () => Promise.reject(new Error('Simulated failure while writing history')),
      },
    };
  },
});

beforeEach(async () => {
  await truncateAllTables(pool);
});

afterEach(async () => {
  expect(await findDispatchStateProblems(pool)).toEqual(NO_PROBLEMS);
});

afterAll(async () => {
  await application.close();
  await failingApplication.close();
  await pool.end();
});

function autoAssign(bookingId: string, body?: object): request.Test {
  const call = request(app).post(`/bookings/${bookingId}/assign`);
  return body === undefined ? call : call.send(body);
}

async function assignedAmbulanceId(response: request.Response): Promise<string | undefined> {
  return Promise.resolve(bookingDetailResponseSchema.parse(response.body).data.ambulance?.id);
}

async function bookingAt(priority: BookingPriority, pickup = PICKUP): Promise<string> {
  return createBooking(app, { priority, ...pickup });
}

/** Makes an ambulance BUSY through a real assignment, so the fleet stays consistent. */
async function occupy(ambulanceId: string): Promise<void> {
  const bookingId = await bookingAt('NORMAL');
  await request(app).post(`/bookings/${bookingId}/assign`).send({ ambulanceId }).expect(200);
}

describe('automatic dispatch: nearest ambulance', () => {
  it.each(['NORMAL', 'URGENT'] as const)(
    'gives a %s booking the nearest ambulance of any type',
    async (priority) => {
      const begumpetBls = await insertAmbulance(application, { type: 'BLS', ...BEGUMPET });
      await insertAmbulance(application, { type: 'ALS', ...BANJARA_HILLS });
      await insertAmbulance(application, { type: 'ALS', ...GACHIBOWLI });

      const response = await autoAssign(await bookingAt(priority)).expect(200);

      expect(await assignedAmbulanceId(response)).toBe(begumpetBls);
      expect(bookingDetailResponseSchema.parse(response.body).data.status).toBe('ASSIGNED');
    },
  );

  it('gives a NORMAL booking an ALS ambulance when that is the nearest', async () => {
    await insertAmbulance(application, { type: 'BLS', ...UPPAL });
    const banjaraAls = await insertAmbulance(application, { type: 'ALS', ...BANJARA_HILLS });

    expect(await assignedAmbulanceId(await autoAssign(await bookingAt('NORMAL')).expect(200))).toBe(
      banjaraAls,
    );
  });

  it('matches an independent Haversine calculation across many pickups and ambulances', async () => {
    const fleet = [
      { latitude: 17.4401, longitude: 78.3489 },
      { latitude: 17.4474, longitude: 78.3762 },
      { latitude: 17.4617, longitude: 78.3633 },
      { latitude: 17.4849, longitude: 78.4138 },
      { latitude: 17.4447, longitude: 78.4664 },
      { latitude: 17.3916, longitude: 78.4398 },
      { latitude: 17.4399, longitude: 78.4983 },
      { latitude: 17.3687, longitude: 78.5247 },
    ];
    const ids: string[] = [];
    for (const position of fleet) {
      ids.push(await insertAmbulance(application, { type: 'BLS', ...position }));
    }
    const pickups = [
      { latitude: 17.45, longitude: 78.38 },
      { latitude: 17.36, longitude: 78.53 },
      { latitude: 17.49, longitude: 78.41 },
      { latitude: 17.4, longitude: 78.45 },
    ];

    for (const pickup of pickups) {
      const available = await prisma.ambulance.findMany({ where: { status: 'AVAILABLE' } });
      const expected = [...available].sort(
        (a, b) => haversineMeters(pickup, a) - haversineMeters(pickup, b) || (a.id < b.id ? -1 : 1),
      )[0]?.id;
      const bookingId = await createBooking(app, {
        priority: 'NORMAL',
        pickupLatitude: pickup.latitude,
        pickupLongitude: pickup.longitude,
      });
      expect(await assignedAmbulanceId(await autoAssign(bookingId).expect(200))).toBe(expected);
    }
    expect(ids).toHaveLength(8);
  });

  it('breaks distance ties by ambulance id', async () => {
    const first = await insertAmbulance(application, { type: 'BLS', ...BEGUMPET });
    const second = await insertAmbulance(application, { type: 'BLS', ...BEGUMPET });
    const lowerId = first < second ? first : second;

    expect(await assignedAmbulanceId(await autoAssign(await bookingAt('URGENT')).expect(200))).toBe(
      lowerId,
    );
  });

  it('treats an empty JSON body the same as no body', async () => {
    const ambulanceId = await insertAmbulance(application, { ...BEGUMPET });
    expect(
      await assignedAmbulanceId(await autoAssign(await bookingAt('NORMAL'), {}).expect(200)),
    ).toBe(ambulanceId);
  });
});

describe('automatic dispatch: CRITICAL bookings', () => {
  it('chooses the nearest ALS even when a BLS ambulance is closer', async () => {
    await insertAmbulance(application, { type: 'BLS', ...BEGUMPET });
    const nearAls = await insertAmbulance(application, { type: 'ALS', ...BANJARA_HILLS });
    await insertAmbulance(application, { type: 'ALS', ...GACHIBOWLI });

    expect(
      await assignedAmbulanceId(await autoAssign(await bookingAt('CRITICAL')).expect(200)),
    ).toBe(nearAls);
  });

  it('falls back to the nearest BLS when no ALS ambulance is AVAILABLE', async () => {
    const nearBls = await insertAmbulance(application, { type: 'BLS', ...BEGUMPET });
    await insertAmbulance(application, { type: 'BLS', ...UPPAL });
    const onlyAls = await insertAmbulance(application, { type: 'ALS', ...BANJARA_HILLS });
    await occupy(onlyAls);

    expect(
      await assignedAmbulanceId(await autoAssign(await bookingAt('CRITICAL')).expect(200)),
    ).toBe(nearBls);
  });
});

describe('automatic dispatch: no ambulance', () => {
  it('returns 409 NO_AMBULANCE_AVAILABLE and leaves the booking untouched', async () => {
    const onlyAmbulance = await insertAmbulance(application, { ...BEGUMPET });
    await occupy(onlyAmbulance);
    const bookingId = await bookingAt('CRITICAL');

    const response = await autoAssign(bookingId).expect(409);

    expect(apiErrorResponseSchema.parse(response.body).error).toEqual({
      code: 'NO_AMBULANCE_AVAILABLE',
      message: 'No ambulance is available right now.',
      details: { retryable: true },
    });
    const booking = await prisma.booking.findUniqueOrThrow({ where: { id: bookingId } });
    expect(booking).toMatchObject({ status: 'REQUESTED', ambulanceId: null, assignedAt: null });
    expect(await prisma.bookingStatusHistory.count({ where: { bookingId } })).toBe(1);
  });

  it('returns 409 NO_AMBULANCE_AVAILABLE with no fleet at all', async () => {
    const response = await autoAssign(await bookingAt('NORMAL')).expect(409);
    expect(apiErrorResponseSchema.parse(response.body).error.code).toBe('NO_AMBULANCE_AVAILABLE');
  });

  it('rejects automatic dispatch for a booking that is not REQUESTED, or does not exist', async () => {
    await insertAmbulance(application, { ...BEGUMPET });
    const cancelled = await bookingAt('NORMAL');
    await request(app)
      .patch(`/bookings/${cancelled}/status`)
      .send({ status: 'CANCELLED' })
      .expect(200);
    const notAssignable = await autoAssign(cancelled).expect(409);
    expect(apiErrorResponseSchema.parse(notAssignable.body).error.code).toBe(
      'BOOKING_NOT_ASSIGNABLE',
    );

    const missing = await autoAssign('7f9c2f61-7a1d-4bb8-9a51-2f5e8f9c1a00').expect(404);
    expect(apiErrorResponseSchema.parse(missing.body).error.code).toBe('BOOKING_NOT_FOUND');
  });
});

describe('dispatcher-selected ambulance', () => {
  it('lets a dispatcher choose a farther ALS for a CRITICAL booking', async () => {
    await insertAmbulance(application, { type: 'ALS', ...BANJARA_HILLS });
    const farAls = await insertAmbulance(application, { type: 'ALS', ...GACHIBOWLI });

    const response = await autoAssign(await bookingAt('CRITICAL'), { ambulanceId: farAls }).expect(
      200,
    );
    expect(await assignedAmbulanceId(response)).toBe(farAls);
  });

  it('refuses a BLS ambulance for a CRITICAL booking while an ALS is AVAILABLE', async () => {
    const bls = await insertAmbulance(application, { type: 'BLS', ...BEGUMPET });
    await insertAmbulance(application, { type: 'ALS', ...GACHIBOWLI });
    const bookingId = await bookingAt('CRITICAL');

    const response = await autoAssign(bookingId, { ambulanceId: bls }).expect(409);

    expect(apiErrorResponseSchema.parse(response.body).error.code).toBe('ALS_REQUIRED');
    expect((await prisma.booking.findUniqueOrThrow({ where: { id: bookingId } })).status).toBe(
      'REQUESTED',
    );
    expect((await prisma.ambulance.findUniqueOrThrow({ where: { id: bls } })).status).toBe(
      'AVAILABLE',
    );
  });

  it('allows a BLS ambulance for a CRITICAL booking when no ALS is AVAILABLE', async () => {
    const bls = await insertAmbulance(application, { type: 'BLS', ...UPPAL });
    const als = await insertAmbulance(application, { type: 'ALS', ...BANJARA_HILLS });
    await occupy(als);

    const response = await autoAssign(await bookingAt('CRITICAL'), { ambulanceId: bls }).expect(
      200,
    );
    expect(await assignedAmbulanceId(response)).toBe(bls);
  });

  it('allows any AVAILABLE ambulance for a non-CRITICAL booking', async () => {
    const farBls = await insertAmbulance(application, { type: 'BLS', ...UPPAL });
    await insertAmbulance(application, { type: 'ALS', ...BANJARA_HILLS });

    const response = await autoAssign(await bookingAt('URGENT'), { ambulanceId: farBls }).expect(
      200,
    );
    expect(await assignedAmbulanceId(response)).toBe(farBls);
  });
});

describe('release and reuse', () => {
  it('releases the ambulance on completion so automatic dispatch can use it again', async () => {
    const ambulanceId = await insertAmbulance(application, { ...BEGUMPET });
    const first = await bookingAt('URGENT');
    await autoAssign(first).expect(200);
    for (const status of ['EN_ROUTE', 'AT_PICKUP', 'TO_HOSPITAL', 'COMPLETED']) {
      await request(app).patch(`/bookings/${first}/status`).send({ status }).expect(200);
    }
    expect((await prisma.ambulance.findUniqueOrThrow({ where: { id: ambulanceId } })).status).toBe(
      'AVAILABLE',
    );

    expect(await assignedAmbulanceId(await autoAssign(await bookingAt('NORMAL')).expect(200))).toBe(
      ambulanceId,
    );
  });

  it('releases the ambulance on cancellation so automatic dispatch can use it again', async () => {
    const ambulanceId = await insertAmbulance(application, { type: 'ALS', ...BANJARA_HILLS });
    const first = await bookingAt('CRITICAL');
    await autoAssign(first).expect(200);
    await request(app).patch(`/bookings/${first}/status`).send({ status: 'CANCELLED' }).expect(200);

    expect(
      await assignedAmbulanceId(await autoAssign(await bookingAt('CRITICAL')).expect(200)),
    ).toBe(ambulanceId);
  });
});

describe('transaction rollback', () => {
  it('leaves booking and ambulance unchanged when automatic dispatch fails part-way', async () => {
    const ambulanceId = await insertAmbulance(application, { type: 'ALS', ...BANJARA_HILLS });
    const bookingId = await bookingAt('CRITICAL');

    await request(failingApplication.app).post(`/bookings/${bookingId}/assign`).expect(500);

    expect(await prisma.booking.findUniqueOrThrow({ where: { id: bookingId } })).toMatchObject({
      status: 'REQUESTED',
      ambulanceId: null,
      assignedAt: null,
    });
    expect((await prisma.ambulance.findUniqueOrThrow({ where: { id: ambulanceId } })).status).toBe(
      'AVAILABLE',
    );
    expect(await prisma.bookingStatusHistory.count({ where: { bookingId } })).toBe(1);
  });
});
