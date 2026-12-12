import {
  apiErrorResponseSchema,
  bookingDetailResponseSchema,
  type BookingStatus,
  type StatusUpdateTarget,
} from '@rapid-dispatch/contracts';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { createRepositories } from '../../../src/infrastructure/database/repositories.js';
import {
  createBooking,
  createTestApplication,
  insertAmbulance,
  ManualClock,
} from '../support/api-test-app.js';
import { createTestPool, truncateAllTables } from '../support/test-database.js';

const pool = createTestPool();
const clock = new ManualClock('2026-12-12T09:00:00.000Z');
const application = createTestApplication({ clock });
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
  clock.set('2026-12-12T09:00:00.000Z');
});

afterAll(async () => {
  await application.close();
  await failingApplication.close();
  await pool.end();
});

function setStatus(bookingId: string, status: string): request.Test {
  return request(app).patch(`/bookings/${bookingId}/status`).send({ status });
}

/** Creates a booking, assigns a fresh ambulance and moves it through the given statuses. */
async function bookingIn(
  status: Exclude<BookingStatus, 'COMPLETED' | 'CANCELLED'>,
): Promise<{ bookingId: string; ambulanceId: string | null }> {
  const bookingId = await createBooking(app);
  if (status === 'REQUESTED') {
    return { bookingId, ambulanceId: null };
  }
  const ambulanceId = await insertAmbulance(application);
  await request(app).post(`/bookings/${bookingId}/assign`).send({ ambulanceId }).expect(200);
  const path: StatusUpdateTarget[] = ['EN_ROUTE', 'AT_PICKUP', 'TO_HOSPITAL'];
  for (const next of path.slice(0, path.indexOf(status as StatusUpdateTarget) + 1)) {
    await setStatus(bookingId, next).expect(200);
  }
  return { bookingId, ambulanceId };
}

async function ambulanceStatus(id: string): Promise<string> {
  return (await prisma.ambulance.findUniqueOrThrow({ where: { id } })).status;
}

describe('PATCH /bookings/:id/status: lifecycle', () => {
  it('moves through the full lifecycle, recording every step with its timestamp', async () => {
    const bookingId = await createBooking(app);
    const ambulanceId = await insertAmbulance(application);
    clock.advance(60_000);
    await request(app).post(`/bookings/${bookingId}/assign`).send({ ambulanceId }).expect(200);

    for (const status of ['EN_ROUTE', 'AT_PICKUP', 'TO_HOSPITAL'] as const) {
      clock.advance(60_000);
      const { data } = bookingDetailResponseSchema.parse(
        (await setStatus(bookingId, status).expect(200)).body,
      );
      expect(data.status).toBe(status);
      expect(data.completedAt).toBeNull();
      expect(await ambulanceStatus(ambulanceId)).toBe('BUSY');
    }

    clock.advance(60_000);
    const { data } = bookingDetailResponseSchema.parse(
      (await setStatus(bookingId, 'COMPLETED').expect(200)).body,
    );

    expect(data.status).toBe('COMPLETED');
    expect(data.completedAt).toBe('2026-12-12T09:05:00.000Z');
    expect(data.cancelledAt).toBeNull();
    expect(data.assignedAt).toBe('2026-12-12T09:01:00.000Z');
    expect(data.ambulance?.id).toBe(ambulanceId);
    expect(
      data.statusHistory.map((entry) => [entry.fromStatus, entry.toStatus, entry.changedAt]),
    ).toEqual([
      [null, 'REQUESTED', '2026-12-12T09:00:00.000Z'],
      ['REQUESTED', 'ASSIGNED', '2026-12-12T09:01:00.000Z'],
      ['ASSIGNED', 'EN_ROUTE', '2026-12-12T09:02:00.000Z'],
      ['EN_ROUTE', 'AT_PICKUP', '2026-12-12T09:03:00.000Z'],
      ['AT_PICKUP', 'TO_HOSPITAL', '2026-12-12T09:04:00.000Z'],
      ['TO_HOSPITAL', 'COMPLETED', '2026-12-12T09:05:00.000Z'],
    ]);
    expect(await ambulanceStatus(ambulanceId)).toBe('AVAILABLE');
  });

  it('lets a released ambulance be assigned again', async () => {
    const { bookingId, ambulanceId } = await bookingIn('TO_HOSPITAL');
    await setStatus(bookingId, 'COMPLETED').expect(200);

    const next = await createBooking(app);
    await request(app).post(`/bookings/${next}/assign`).send({ ambulanceId }).expect(200);
    expect(await ambulanceStatus(ambulanceId ?? '')).toBe('BUSY');
  });
});

describe('PATCH /bookings/:id/status: cancellation', () => {
  it('cancels a REQUESTED booking with no ambulance to release', async () => {
    const { bookingId } = await bookingIn('REQUESTED');
    clock.advance(30_000);
    const { data } = bookingDetailResponseSchema.parse(
      (await setStatus(bookingId, 'CANCELLED').expect(200)).body,
    );
    expect(data).toMatchObject({
      status: 'CANCELLED',
      cancelledAt: '2026-12-12T09:00:30.000Z',
      completedAt: null,
      ambulance: null,
    });
  });

  it.each(['ASSIGNED', 'EN_ROUTE', 'AT_PICKUP'] as const)(
    'cancels a %s booking, keeps its ambulance on record and releases the ambulance',
    async (status) => {
      const { bookingId, ambulanceId } = await bookingIn(status);
      const { data } = bookingDetailResponseSchema.parse(
        (await setStatus(bookingId, 'CANCELLED').expect(200)).body,
      );

      expect(data.status).toBe('CANCELLED');
      expect(data.cancelledAt).not.toBeNull();
      expect(data.ambulance?.id).toBe(ambulanceId);
      expect(data.statusHistory.at(-1)).toMatchObject({
        fromStatus: status,
        toStatus: 'CANCELLED',
      });
      expect(await ambulanceStatus(ambulanceId ?? '')).toBe('AVAILABLE');
    },
  );

  it('refuses to cancel once the patient is on the way to hospital', async () => {
    const { bookingId, ambulanceId } = await bookingIn('TO_HOSPITAL');
    const response = await setStatus(bookingId, 'CANCELLED').expect(409);
    const { error } = apiErrorResponseSchema.parse(response.body);
    expect(error.code).toBe('INVALID_STATUS_TRANSITION');
    expect(error.details).toEqual({
      currentStatus: 'TO_HOSPITAL',
      requestedStatus: 'CANCELLED',
      allowedStatuses: ['COMPLETED'],
    });
    expect(await ambulanceStatus(ambulanceId ?? '')).toBe('BUSY');
  });
});

describe('PATCH /bookings/:id/status: invalid requests', () => {
  it.each([
    ['REQUESTED', 'EN_ROUTE'],
    ['REQUESTED', 'COMPLETED'],
    ['ASSIGNED', 'AT_PICKUP'],
    ['ASSIGNED', 'COMPLETED'],
    ['EN_ROUTE', 'TO_HOSPITAL'],
    ['AT_PICKUP', 'COMPLETED'],
    ['EN_ROUTE', 'EN_ROUTE'],
  ] as const)('rejects %s -> %s with 409 and changes nothing', async (from, to) => {
    const { bookingId } = await bookingIn(from);
    const historyBefore = await prisma.bookingStatusHistory.count({ where: { bookingId } });

    const response = await setStatus(bookingId, to).expect(409);

    expect(apiErrorResponseSchema.parse(response.body).error.code).toBe(
      'INVALID_STATUS_TRANSITION',
    );
    const booking = await prisma.booking.findUniqueOrThrow({ where: { id: bookingId } });
    expect(booking.status).toBe(from);
    expect(await prisma.bookingStatusHistory.count({ where: { bookingId } })).toBe(historyBefore);
  });

  it.each(['COMPLETED', 'CANCELLED'] as const)('treats %s as final', async (terminal) => {
    const { bookingId } = await bookingIn(terminal === 'COMPLETED' ? 'TO_HOSPITAL' : 'REQUESTED');
    await setStatus(bookingId, terminal).expect(200);
    for (const next of ['EN_ROUTE', 'CANCELLED', 'COMPLETED']) {
      const response = await setStatus(bookingId, next).expect(409);
      expect(apiErrorResponseSchema.parse(response.body).error.code).toBe(
        'INVALID_STATUS_TRANSITION',
      );
    }
  });

  it.each(['ASSIGNED', 'REQUESTED', 'DONE'])('rejects status %s with 400', async (status) => {
    const { bookingId } = await bookingIn('REQUESTED');
    const response = await setStatus(bookingId, status).expect(400);
    expect(apiErrorResponseSchema.parse(response.body).error.code).toBe('VALIDATION_ERROR');
    expect((await prisma.booking.findUniqueOrThrow({ where: { id: bookingId } })).status).toBe(
      'REQUESTED',
    );
  });

  it('returns 404 BOOKING_NOT_FOUND for an unknown booking', async () => {
    const response = await setStatus('7f9c2f61-7a1d-4bb8-9a51-2f5e8f9c1a00', 'CANCELLED').expect(
      404,
    );
    expect(apiErrorResponseSchema.parse(response.body).error.code).toBe('BOOKING_NOT_FOUND');
  });
});

describe('PATCH /bookings/:id/status: transactions', () => {
  it('rolls back the booking and ambulance when recording history fails', async () => {
    const { bookingId, ambulanceId } = await bookingIn('TO_HOSPITAL');

    await request(failingApplication.app)
      .patch(`/bookings/${bookingId}/status`)
      .send({ status: 'COMPLETED' })
      .expect(500);

    const booking = await prisma.booking.findUniqueOrThrow({ where: { id: bookingId } });
    expect(booking).toMatchObject({ status: 'TO_HOSPITAL', completedAt: null });
    expect(await ambulanceStatus(ambulanceId ?? '')).toBe('BUSY');
    expect(
      await prisma.bookingStatusHistory.count({ where: { bookingId, toStatus: 'COMPLETED' } }),
    ).toBe(0);
  });

  it('applies only one of two simultaneous changes to the same booking', async () => {
    const { bookingId, ambulanceId } = await bookingIn('AT_PICKUP');

    const responses = await Promise.all([
      setStatus(bookingId, 'TO_HOSPITAL'),
      setStatus(bookingId, 'CANCELLED'),
    ]);

    expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
    const history = await prisma.bookingStatusHistory.count({
      where: { bookingId, fromStatus: 'AT_PICKUP' },
    });
    expect(history).toBe(1);
    const booking = await prisma.booking.findUniqueOrThrow({ where: { id: bookingId } });
    const expectedAmbulance = booking.status === 'CANCELLED' ? 'AVAILABLE' : 'BUSY';
    expect(await ambulanceStatus(ambulanceId ?? '')).toBe(expectedAmbulance);
  });
});
