import { apiErrorResponseSchema, bookingDetailResponseSchema } from '@rapid-dispatch/contracts';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { createRepositories } from '../../../src/infrastructure/database/repositories.js';
import {
  createBooking,
  createTestApplication,
  expectNoPatientDataInLogs,
  insertAmbulance,
  insertBooking,
} from '../support/api-test-app.js';
import { createTestPool, truncateAllTables } from '../support/test-database.js';

const UNKNOWN_ID = '7f9c2f61-7a1d-4bb8-9a51-2f5e8f9c1a00';

const pool = createTestPool();
const application = createTestApplication();
const { app, prisma } = application;

// Same application, except that writing a history entry always fails part-way through.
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

afterAll(async () => {
  await application.close();
  await failingApplication.close();
  await pool.end();
});

function assign(bookingId: string, ambulanceId: string): request.Test {
  return request(app).post(`/bookings/${bookingId}/assign`).send({ ambulanceId });
}

async function errorCode(response: request.Response): Promise<string> {
  return Promise.resolve(apiErrorResponseSchema.parse(response.body).error.code);
}

describe('POST /bookings/:id/assign', () => {
  it('assigns the ambulance, marks it BUSY and records REQUESTED -> ASSIGNED', async () => {
    const bookingId = await createBooking(app, { priority: 'CRITICAL' });
    const ambulanceId = await insertAmbulance(application, {
      type: 'ALS',
      vehicleNumber: 'TS09ZZ7001',
    });

    const response = await assign(bookingId, ambulanceId).expect(200);
    const { data } = bookingDetailResponseSchema.parse(response.body);

    expect(data.status).toBe('ASSIGNED');
    expect(data.ambulance).toEqual({
      id: ambulanceId,
      vehicleNumber: 'TS09ZZ7001',
      callSign: null,
      type: 'ALS',
    });
    expect(data.assignedAt).not.toBeNull();
    expect(data.statusHistory.map((entry) => [entry.fromStatus, entry.toStatus])).toEqual([
      [null, 'REQUESTED'],
      ['REQUESTED', 'ASSIGNED'],
    ]);
    expect(data.statusHistory[1]?.changedAt).toBe(data.assignedAt);

    const ambulance = await prisma.ambulance.findUniqueOrThrow({ where: { id: ambulanceId } });
    expect(ambulance.status).toBe('BUSY');
  });

  it('returns 404 BOOKING_NOT_FOUND for an unknown booking', async () => {
    const ambulanceId = await insertAmbulance(application);
    const response = await assign(UNKNOWN_ID, ambulanceId).expect(404);
    expect(await errorCode(response)).toBe('BOOKING_NOT_FOUND');
    expect((await prisma.ambulance.findUniqueOrThrow({ where: { id: ambulanceId } })).status).toBe(
      'AVAILABLE',
    );
  });

  it('returns 404 AMBULANCE_NOT_FOUND for an unknown ambulance and leaves the booking REQUESTED', async () => {
    const bookingId = await createBooking(app);
    const response = await assign(bookingId, UNKNOWN_ID).expect(404);
    expect(await errorCode(response)).toBe('AMBULANCE_NOT_FOUND');
    const booking = await prisma.booking.findUniqueOrThrow({ where: { id: bookingId } });
    expect(booking.status).toBe('REQUESTED');
  });

  it('returns 409 AMBULANCE_NOT_AVAILABLE for a BUSY ambulance', async () => {
    const bookingId = await createBooking(app);
    const ambulanceId = await insertAmbulance(application, { status: 'BUSY' });
    const response = await assign(bookingId, ambulanceId).expect(409);
    expect(await errorCode(response)).toBe('AMBULANCE_NOT_AVAILABLE');
  });

  it('returns 409 BOOKING_NOT_ASSIGNABLE when the booking is already assigned', async () => {
    const bookingId = await createBooking(app);
    const first = await insertAmbulance(application);
    const second = await insertAmbulance(application);
    await assign(bookingId, first).expect(200);

    const response = await assign(bookingId, second).expect(409);
    expect(await errorCode(response)).toBe('BOOKING_NOT_ASSIGNABLE');
    expect((await prisma.ambulance.findUniqueOrThrow({ where: { id: second } })).status).toBe(
      'AVAILABLE',
    );
  });

  it.each(['COMPLETED', 'CANCELLED', 'EN_ROUTE'] as const)(
    'returns 409 BOOKING_NOT_ASSIGNABLE for a %s booking',
    async (status) => {
      const holder = await insertAmbulance(application, { status: 'BUSY' });
      const bookingId = await insertBooking(application, { status, ambulanceId: holder });
      const ambulanceId = await insertAmbulance(application);
      const response = await assign(bookingId, ambulanceId).expect(409);
      expect(await errorCode(response)).toBe('BOOKING_NOT_ASSIGNABLE');
    },
  );

  it('returns 409 BOOKING_NOT_ASSIGNABLE for a booking cancelled before assignment', async () => {
    const bookingId = await insertBooking(application, { status: 'CANCELLED' });
    const ambulanceId = await insertAmbulance(application);
    const response = await assign(bookingId, ambulanceId).expect(409);
    expect(await errorCode(response)).toBe('BOOKING_NOT_ASSIGNABLE');
  });

  it.each([
    ['a missing ambulanceId', {}],
    ['an ambulanceId that is not a UUID', { ambulanceId: 'ALS-01' }],
    ['extra fields', { ambulanceId: UNKNOWN_ID, force: true }],
  ])('returns 400 for %s', async (_label, body) => {
    const bookingId = await createBooking(app);
    const response = await request(app)
      .post(`/bookings/${bookingId}/assign`)
      .send(body)
      .expect(400);
    expect(await errorCode(response)).toBe('VALIDATION_ERROR');
  });

  it('never lets two bookings take the same ambulance at the same time', async () => {
    const ambulanceId = await insertAmbulance(application);
    const bookingIds = await Promise.all([
      createBooking(app),
      createBooking(app),
      createBooking(app),
    ]);

    const responses = await Promise.all(
      bookingIds.map((bookingId) => assign(bookingId, ambulanceId)),
    );

    expect(responses.filter((response) => response.status === 200)).toHaveLength(1);
    for (const response of responses.filter((r) => r.status !== 200)) {
      expect(response.status).toBe(409);
    }
    expect(await prisma.booking.count({ where: { ambulanceId } })).toBe(1);
    expect(await prisma.booking.count({ where: { status: 'ASSIGNED' } })).toBe(1);
    expect(await prisma.bookingStatusHistory.count({ where: { toStatus: 'ASSIGNED' } })).toBe(1);
  });

  it('never assigns one booking twice when two ambulances are sent at the same time', async () => {
    const bookingId = await createBooking(app);
    const ambulanceIds = await Promise.all([
      insertAmbulance(application),
      insertAmbulance(application),
    ]);

    const responses = await Promise.all(
      ambulanceIds.map((ambulanceId) => assign(bookingId, ambulanceId)),
    );

    expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
    expect(await prisma.ambulance.count({ where: { status: 'BUSY' } })).toBe(1);
    expect(
      await prisma.bookingStatusHistory.count({ where: { bookingId, toStatus: 'ASSIGNED' } }),
    ).toBe(1);
  });

  it('rolls back the booking and ambulance when a later step fails', async () => {
    const bookingId = await createBooking(app);
    const ambulanceId = await insertAmbulance(application);

    const response = await request(failingApplication.app)
      .post(`/bookings/${bookingId}/assign`)
      .send({ ambulanceId })
      .expect(500);

    expect(apiErrorResponseSchema.parse(response.body).error).toEqual({
      code: 'INTERNAL_ERROR',
      message: 'An unexpected error occurred.',
    });
    const booking = await prisma.booking.findUniqueOrThrow({ where: { id: bookingId } });
    expect(booking).toMatchObject({ status: 'REQUESTED', ambulanceId: null, assignedAt: null });
    expect((await prisma.ambulance.findUniqueOrThrow({ where: { id: ambulanceId } })).status).toBe(
      'AVAILABLE',
    );
    expect(await prisma.bookingStatusHistory.count({ where: { bookingId } })).toBe(1);
    expect(failingApplication.logs.join('\n')).toContain('Simulated failure while writing history');
    expectNoPatientDataInLogs(failingApplication.logs);
  });
});
