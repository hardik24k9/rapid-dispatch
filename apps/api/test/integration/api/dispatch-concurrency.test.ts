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
  holdAmbulanceLock,
  holdBookingLock,
  NO_PROBLEMS,
  type HeldLock,
} from '../support/dispatch-support.js';
import { createTestPool, truncateAllTables } from '../support/test-database.js';

// Real overlapping transactions on PostgreSQL. A "holder" is a separate session that keeps a
// row locked, exactly like another dispatcher's request part-way through its transaction.

const PICKUP = { pickupLatitude: 17.4375, pickupLongitude: 78.4482 };
const BEGUMPET = { latitude: 17.4447, longitude: 78.4664 };
const BANJARA_HILLS = { latitude: 17.4156, longitude: 78.4347 };
const GACHIBOWLI = { latitude: 17.4401, longitude: 78.3489 };
const UPPAL = { latitude: 17.4058, longitude: 78.5591 };

/** Called in place of the pause between attempts, so a test can act between them. */
let beforeRetry: (() => Promise<void>) | undefined;
const retryPauses: number[] = [];

const pool = createTestPool();
const application = createTestApplication({
  dispatch: {
    lockTimeoutMs: 300,
    retryDelaysMs: [10, 10],
    sleep: async (milliseconds) => {
      retryPauses.push(milliseconds);
      await beforeRetry?.();
    },
  },
});
const { app, prisma } = application;
const holders: HeldLock[] = [];

beforeEach(async () => {
  await truncateAllTables(pool);
  beforeRetry = undefined;
  retryPauses.length = 0;
});

afterEach(async () => {
  await Promise.all(holders.splice(0).map((holder) => holder.rollback()));
  expect(await findDispatchStateProblems(pool)).toEqual(NO_PROBLEMS);
});

afterAll(async () => {
  await application.close();
  await pool.end();
});

async function hold(promise: Promise<HeldLock>): Promise<HeldLock> {
  const holder = await promise;
  holders.push(holder);
  return holder;
}

function assign(bookingId: string, ambulanceId?: string): request.Test {
  const call = request(app).post(`/bookings/${bookingId}/assign`);
  return ambulanceId === undefined ? call : call.send({ ambulanceId });
}

function bookingAt(priority: BookingPriority): Promise<string> {
  return createBooking(app, { priority, ...PICKUP });
}

function errorCode(response: request.Response): string {
  return apiErrorResponseSchema.parse(response.body).error.code;
}

function ambulanceOf(response: request.Response): string | undefined {
  return bookingDetailResponseSchema.parse(response.body).data.ambulance?.id;
}

async function statusOf(table: 'booking' | 'ambulance', id: string): Promise<string> {
  const record =
    table === 'booking'
      ? await prisma.booking.findUniqueOrThrow({ where: { id } })
      : await prisma.ambulance.findUniqueOrThrow({ where: { id } });
  return record.status;
}

describe('competing bookings', () => {
  it('assigns one AVAILABLE ambulance to exactly one of two simultaneous bookings (10 rounds)', async () => {
    for (let round = 0; round < 10; round += 1) {
      await truncateAllTables(pool);
      const ambulanceId = await insertAmbulance(application, { ...BEGUMPET });
      const bookingIds = [await bookingAt('NORMAL'), await bookingAt('URGENT')];

      const responses = await Promise.all(bookingIds.map((id) => assign(id)));

      const winners = responses.filter((response) => response.status === 200);
      const losers = responses.filter((response) => response.status !== 200);
      expect(winners).toHaveLength(1);
      const [winner] = winners;
      const [loser] = losers;
      if (winner === undefined || loser === undefined) {
        throw new Error('Expected one winner and one loser.');
      }
      expect(ambulanceOf(winner)).toBe(ambulanceId);
      expect(losers).toHaveLength(1);
      expect(loser.status).toBe(409);
      expect(['NO_AMBULANCE_AVAILABLE', 'ASSIGNMENT_CONTENDED']).toContain(errorCode(loser));

      const statuses = await Promise.all(bookingIds.map((id) => statusOf('booking', id)));
      expect(statuses.sort()).toEqual(['ASSIGNED', 'REQUESTED']);
      expect(await prisma.booking.count({ where: { ambulanceId } })).toBe(1);
      expect(await findDispatchStateProblems(pool)).toEqual(NO_PROBLEMS);
    }
  });

  it('gives three ambulances to exactly three of six simultaneous bookings, each a different one', async () => {
    const ambulanceIds = [
      await insertAmbulance(application, { ...BEGUMPET }),
      await insertAmbulance(application, { ...UPPAL }),
      await insertAmbulance(application, { ...GACHIBOWLI }),
    ];
    const bookingIds = await Promise.all(Array.from({ length: 6 }, () => bookingAt('NORMAL')));

    const responses = await Promise.all(bookingIds.map((id) => assign(id)));

    const assigned = responses.filter((response) => response.status === 200).map(ambulanceOf);
    expect(assigned.sort()).toEqual([...ambulanceIds].sort());
    expect(responses.filter((response) => response.status === 409)).toHaveLength(3);
    expect(await prisma.booking.count({ where: { status: 'REQUESTED' } })).toBe(3);
    expect(await prisma.ambulance.count({ where: { status: 'BUSY' } })).toBe(3);
  });

  it('assigns one booking only once when it is dispatched four times at once', async () => {
    await insertAmbulance(application, { ...BEGUMPET });
    await insertAmbulance(application, { ...UPPAL });
    await insertAmbulance(application, { ...GACHIBOWLI });
    const bookingId = await bookingAt('URGENT');

    const responses = await Promise.all(Array.from({ length: 4 }, () => assign(bookingId)));

    expect(responses.filter((response) => response.status === 200)).toHaveLength(1);
    for (const response of responses.filter((r) => r.status !== 200)) {
      expect(response.status).toBe(409);
      expect(['BOOKING_NOT_ASSIGNABLE', 'ASSIGNMENT_CONTENDED']).toContain(errorCode(response));
    }
    expect(await prisma.ambulance.count({ where: { status: 'BUSY' } })).toBe(1);
    expect(
      await prisma.bookingStatusHistory.count({ where: { bookingId, toStatus: 'ASSIGNED' } }),
    ).toBe(1);
  });

  it('keeps every booking history consistent when many bookings compete', async () => {
    await insertAmbulance(application, { type: 'ALS', ...BANJARA_HILLS });
    await insertAmbulance(application, { type: 'BLS', ...BEGUMPET });
    await insertAmbulance(application, { type: 'BLS', ...UPPAL });
    const priorities: BookingPriority[] = [
      'CRITICAL',
      'NORMAL',
      'URGENT',
      'CRITICAL',
      'NORMAL',
      'URGENT',
      'NORMAL',
      'CRITICAL',
    ];
    const bookingIds = await Promise.all(priorities.map((priority) => bookingAt(priority)));

    const responses = await Promise.all(bookingIds.map((id) => assign(id)));

    expect(responses.filter((response) => response.status === 200)).toHaveLength(3);
    expect(await prisma.bookingStatusHistory.count({ where: { toStatus: 'ASSIGNED' } })).toBe(3);
    expect(await prisma.bookingStatusHistory.count({ where: { fromStatus: null } })).toBe(8);
    // afterEach also checks that every history is one unbroken chain ending in the booking's status.
  });
});

describe('BUSY ambulances', () => {
  it('rejects every simultaneous request for an ambulance that is already BUSY', async () => {
    const ambulanceId = await insertAmbulance(application, { ...BEGUMPET });
    await assign(await bookingAt('NORMAL'), ambulanceId).expect(200);
    const bookingIds = await Promise.all(Array.from({ length: 5 }, () => bookingAt('URGENT')));

    const manual = await Promise.all(bookingIds.map((id) => assign(id, ambulanceId)));
    const automatic = await Promise.all(bookingIds.map((id) => assign(id)));

    for (const response of manual) {
      expect(response.status).toBe(409);
      expect(errorCode(response)).toBe('AMBULANCE_NOT_AVAILABLE');
    }
    for (const response of automatic) {
      expect(response.status).toBe(409);
      expect(errorCode(response)).toBe('NO_AMBULANCE_AVAILABLE');
    }
    expect(await prisma.booking.count({ where: { ambulanceId } })).toBe(1);
  });

  it('lets only one of simultaneous manual and automatic requests take the last ambulance', async () => {
    const ambulanceId = await insertAmbulance(application, { ...BEGUMPET });
    const bookingIds = await Promise.all(Array.from({ length: 6 }, () => bookingAt('NORMAL')));

    const responses = await Promise.all(
      bookingIds.map((id, index) => assign(id, index % 2 === 0 ? ambulanceId : undefined)),
    );

    expect(responses.filter((response) => response.status === 200)).toHaveLength(1);
    expect(await prisma.booking.count({ where: { ambulanceId } })).toBe(1);
  });
});

describe('ALS locked by another transaction', () => {
  it('does NOT fall back to BLS for a CRITICAL booking while an AVAILABLE ALS is locked', async () => {
    const als = await insertAmbulance(application, { type: 'ALS', ...GACHIBOWLI });
    const nearBls = await insertAmbulance(application, { type: 'BLS', ...BEGUMPET });
    const bookingId = await bookingAt('CRITICAL');
    await hold(holdAmbulanceLock(als));

    const response = await assign(bookingId).expect(409);

    const { error } = apiErrorResponseSchema.parse(response.body);
    expect(error.code).toBe('ASSIGNMENT_CONTENDED');
    expect(error.details).toEqual({ retryable: true });
    expect(response.headers['retry-after']).toBe('1');
    expect(retryPauses).toEqual([10, 10]);
    expect(await statusOf('booking', bookingId)).toBe('REQUESTED');
    expect(await statusOf('ambulance', nearBls)).toBe('AVAILABLE');
    expect(await statusOf('ambulance', als)).toBe('AVAILABLE');
    expect(await prisma.bookingStatusHistory.count({ where: { bookingId } })).toBe(1);
  });

  it('assigns the ALS when the request is retried after the lock is released', async () => {
    const als = await insertAmbulance(application, { type: 'ALS', ...GACHIBOWLI });
    await insertAmbulance(application, { type: 'BLS', ...BEGUMPET });
    const bookingId = await bookingAt('CRITICAL');
    const holder = await hold(holdAmbulanceLock(als));

    await assign(bookingId).expect(409);
    await holder.rollback();
    const retried = await assign(bookingId).expect(200);

    expect(ambulanceOf(retried)).toBe(als);
  });

  it('gets the ALS within the same request when the lock is released between attempts', async () => {
    const als = await insertAmbulance(application, { type: 'ALS', ...GACHIBOWLI });
    await insertAmbulance(application, { type: 'BLS', ...BEGUMPET });
    const bookingId = await bookingAt('CRITICAL');
    const holder = await hold(holdAmbulanceLock(als));
    beforeRetry = () => holder.rollback();

    const response = await assign(bookingId).expect(200);

    expect(ambulanceOf(response)).toBe(als);
    expect(retryPauses).toHaveLength(1);
  });

  it('falls back to BLS only after the other transaction commits the ALS as BUSY', async () => {
    const als = await insertAmbulance(application, { type: 'ALS', ...BANJARA_HILLS });
    const nearBls = await insertAmbulance(application, { type: 'BLS', ...BEGUMPET });
    const otherBooking = await bookingAt('CRITICAL');
    const bookingId = await bookingAt('CRITICAL');
    const holder = await hold(holdAmbulanceLock(als));
    // The holder is another dispatcher's assignment of the ALS; it commits between our attempts.
    beforeRetry = () =>
      holder.commitAfter([
        {
          sql: `UPDATE booking SET status = 'ASSIGNED', ambulance_id = $2, assigned_at = now(), updated_at = now() WHERE id = $1`,
          values: [otherBooking, als],
        },
        {
          sql: `UPDATE ambulance SET status = 'BUSY', updated_at = now() WHERE id = $1`,
          values: [als],
        },
        {
          sql: `INSERT INTO booking_status_history (booking_id, from_status, to_status) VALUES ($1, 'REQUESTED', 'ASSIGNED')`,
          values: [otherBooking],
        },
      ]);

    const response = await assign(bookingId).expect(200);

    expect(ambulanceOf(response)).toBe(nearBls);
    expect(retryPauses).toHaveLength(1);
    expect(await statusOf('booking', otherBooking)).toBe('ASSIGNED');
  });

  it('uses another unlocked ALS straight away instead of waiting', async () => {
    const nearAls = await insertAmbulance(application, { type: 'ALS', ...BANJARA_HILLS });
    const farAls = await insertAmbulance(application, { type: 'ALS', ...GACHIBOWLI });
    await insertAmbulance(application, { type: 'BLS', ...BEGUMPET });
    await hold(holdAmbulanceLock(nearAls));

    const response = await assign(await bookingAt('CRITICAL')).expect(200);

    expect(ambulanceOf(response)).toBe(farAls);
    expect(retryPauses).toHaveLength(0);
  });
});

describe('lock contention on other paths', () => {
  it('skips a locked ambulance for a non-CRITICAL booking and takes the next nearest', async () => {
    const nearest = await insertAmbulance(application, { ...BEGUMPET });
    const next = await insertAmbulance(application, { ...UPPAL });
    await hold(holdAmbulanceLock(nearest));

    const response = await assign(await bookingAt('NORMAL')).expect(200);

    expect(ambulanceOf(response)).toBe(next);
    expect(retryPauses).toHaveLength(0);
  });

  it('reports contention, not "no ambulance", when every AVAILABLE ambulance is locked', async () => {
    const only = await insertAmbulance(application, { ...BEGUMPET });
    const bookingId = await bookingAt('URGENT');
    const holder = await hold(holdAmbulanceLock(only));

    const response = await assign(bookingId).expect(409);
    expect(errorCode(response)).toBe('ASSIGNMENT_CONTENDED');

    await holder.rollback();
    expect(ambulanceOf(await assign(bookingId).expect(200))).toBe(only);
  });

  it('times out waiting for a dispatcher-chosen ambulance that is locked, then succeeds on retry', async () => {
    const ambulanceId = await insertAmbulance(application, { ...BEGUMPET });
    const bookingId = await bookingAt('NORMAL');
    const holder = await hold(holdAmbulanceLock(ambulanceId));

    const contended = await assign(bookingId, ambulanceId).expect(409);
    expect(errorCode(contended)).toBe('ASSIGNMENT_CONTENDED');
    expect(await statusOf('booking', bookingId)).toBe('REQUESTED');

    await holder.rollback();

    // Second request: the lock is held again, and released while the request waits to retry.
    retryPauses.length = 0;
    const second = await hold(holdAmbulanceLock(ambulanceId));
    beforeRetry = () => second.rollback();
    expect(ambulanceOf(await assign(bookingId, ambulanceId).expect(200))).toBe(ambulanceId);
    expect(retryPauses).toHaveLength(1);
  });

  it('waits for a locked booking only briefly and changes nothing when it times out', async () => {
    const ambulanceId = await insertAmbulance(application, { ...BEGUMPET });
    const bookingId = await bookingAt('NORMAL');
    const holder = await hold(holdBookingLock(bookingId));

    const started = Date.now();
    const response = await assign(bookingId).expect(409);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(errorCode(response)).toBe('ASSIGNMENT_CONTENDED');
    expect(await statusOf('booking', bookingId)).toBe('REQUESTED');
    expect(await statusOf('ambulance', ambulanceId)).toBe('AVAILABLE');

    await holder.rollback();
    expect(ambulanceOf(await assign(bookingId).expect(200))).toBe(ambulanceId);
  });
});

describe('release racing with assignment', () => {
  it('keeps ambulance status consistent when a completion and a new dispatch overlap (5 rounds)', async () => {
    for (let round = 0; round < 5; round += 1) {
      await truncateAllTables(pool);
      const ambulanceId = await insertAmbulance(application, { ...BEGUMPET });
      const first = await bookingAt('NORMAL');
      await assign(first).expect(200);
      for (const status of ['EN_ROUTE', 'AT_PICKUP', 'TO_HOSPITAL']) {
        await request(app).patch(`/bookings/${first}/status`).send({ status }).expect(200);
      }
      const second = await bookingAt('CRITICAL');

      const [completed, dispatched] = await Promise.all([
        request(app).patch(`/bookings/${first}/status`).send({ status: 'COMPLETED' }),
        assign(second),
      ]);

      expect(completed.status).toBe(200);
      if (dispatched.status === 200) {
        expect(ambulanceOf(dispatched)).toBe(ambulanceId);
        expect(await statusOf('ambulance', ambulanceId)).toBe('BUSY');
      } else {
        expect(['NO_AMBULANCE_AVAILABLE', 'ASSIGNMENT_CONTENDED']).toContain(errorCode(dispatched));
        expect(await statusOf('ambulance', ambulanceId)).toBe('AVAILABLE');
        expect(await statusOf('booking', second)).toBe('REQUESTED');
      }
      expect(await findDispatchStateProblems(pool)).toEqual(NO_PROBLEMS);
    }
  });

  it('cancelling an assigned booking under contention releases its ambulance exactly once', async () => {
    const ambulanceId = await insertAmbulance(application, { type: 'ALS', ...BANJARA_HILLS });
    const bookingId = await bookingAt('CRITICAL');
    await assign(bookingId).expect(200);

    const responses = await Promise.all([
      request(app).patch(`/bookings/${bookingId}/status`).send({ status: 'CANCELLED' }),
      request(app).patch(`/bookings/${bookingId}/status`).send({ status: 'CANCELLED' }),
    ]);

    expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
    expect(await statusOf('ambulance', ambulanceId)).toBe('AVAILABLE');
    expect(
      await prisma.bookingStatusHistory.count({ where: { bookingId, toStatus: 'CANCELLED' } }),
    ).toBe(1);
  });
});

describe('ALS released and re-locked during a CRITICAL fallback', () => {
  // Interleaving forced through a hook that fires once, right after dispatch has confirmed
  // "no ALS is AVAILABLE" and before its fallback query:
  //   1. another transaction completes the ALS's booking and commits: the ALS is AVAILABLE;
  //   2. a second transaction locks that ALS and updates it to BUSY, without committing.
  // The fallback query (SKIP LOCKED) then passes over the locked ALS and finds the BLS.
  let interleave: (() => Promise<void>) | undefined;
  const fallbackResults: (string | null)[] = [];

  const racingApplication = createTestApplication({
    dispatch: { lockTimeoutMs: 300, retryDelaysMs: [10, 10], sleep: () => Promise.resolve() },
    createRepositories: (db) => {
      const repositories = createRepositories(db);
      return {
        ...repositories,
        ambulances: {
          ...repositories.ambulances,
          hasAvailable: async (type) => {
            const result = await repositories.ambulances.hasAvailable(type);
            const pending = interleave;
            if (type === 'ALS' && !result && pending !== undefined) {
              interleave = undefined;
              await pending();
            }
            return result;
          },
          lockNearestAvailable: async (origin, query) => {
            const found = await repositories.ambulances.lockNearestAvailable(origin, query);
            if (query?.preferAls === true) {
              fallbackResults.push(found?.id ?? null);
            }
            return found;
          },
        },
      };
    },
  });

  afterAll(async () => {
    await racingApplication.close();
  });

  it('does not keep the BLS when an ALS became AVAILABLE and was locked, and uses BLS only after that commits', async () => {
    fallbackResults.length = 0;
    const als = await insertAmbulance(application, { type: 'ALS', ...BANJARA_HILLS });
    const bls = await insertAmbulance(application, { type: 'BLS', ...BEGUMPET });

    // The ALS starts BUSY on a booking that is on its way to hospital.
    const alsBooking = await bookingAt('CRITICAL');
    await assign(alsBooking, als).expect(200);
    for (const status of ['EN_ROUTE', 'AT_PICKUP', 'TO_HOSPITAL']) {
      await request(app).patch(`/bookings/${alsBooking}/status`).send({ status }).expect(200);
    }
    const competingBooking = await bookingAt('CRITICAL');
    const bookingId = await bookingAt('CRITICAL');

    let competitor: HeldLock | undefined;
    interleave = async () => {
      // 1. Complete the ALS's booking and commit: the ALS is now AVAILABLE in committed state.
      const releaser = await pool.connect();
      try {
        await releaser.query('BEGIN');
        await releaser.query(
          `UPDATE booking SET status = 'COMPLETED', completed_at = now(), updated_at = now() WHERE id = $1`,
          [alsBooking],
        );
        await releaser.query(
          `UPDATE ambulance SET status = 'AVAILABLE', updated_at = now() WHERE id = $1`,
          [als],
        );
        await releaser.query(
          `INSERT INTO booking_status_history (booking_id, from_status, to_status) VALUES ($1, 'TO_HOSPITAL', 'COMPLETED')`,
          [alsBooking],
        );
        await releaser.query('COMMIT');
      } finally {
        releaser.release();
      }
      // 2. Another assignment locks the ALS and marks it BUSY, but has not committed yet.
      competitor = await hold(holdAmbulanceLock(als));
      await competitor.execute([
        {
          sql: `UPDATE booking SET status = 'ASSIGNED', ambulance_id = $2, assigned_at = now(), updated_at = now() WHERE id = $1`,
          values: [competingBooking, als],
        },
        {
          sql: `UPDATE ambulance SET status = 'BUSY', updated_at = now() WHERE id = $1`,
          values: [als],
        },
        {
          sql: `INSERT INTO booking_status_history (booking_id, from_status, to_status) VALUES ($1, 'REQUESTED', 'ASSIGNED')`,
          values: [competingBooking],
        },
      ]);
    };

    const contended = await request(racingApplication.app)
      .post(`/bookings/${bookingId}/assign`)
      .expect(409);

    // The interleaving really happened: the fallback found the BLS, and it was not kept.
    expect(interleave).toBeUndefined();
    expect(fallbackResults[0]).toBe(bls);
    const { error } = apiErrorResponseSchema.parse(contended.body);
    expect(error).toMatchObject({ code: 'ASSIGNMENT_CONTENDED', details: { retryable: true } });
    expect(contended.headers['retry-after']).toBe('1');
    expect(await statusOf('booking', bookingId)).toBe('REQUESTED');
    expect(await prisma.bookingStatusHistory.count({ where: { bookingId } })).toBe(1);
    expect(await statusOf('ambulance', bls)).toBe('AVAILABLE');
    expect(await prisma.booking.count({ where: { ambulanceId: bls } })).toBe(0);

    // Once the competing assignment commits, the ALS is committed BUSY and BLS is the right answer.
    await competitor?.commit();
    const retried = await request(racingApplication.app)
      .post(`/bookings/${bookingId}/assign`)
      .expect(200);
    expect(ambulanceOf(retried)).toBe(bls);
    expect(await statusOf('booking', competingBooking)).toBe('ASSIGNED');
    expect(await statusOf('ambulance', als)).toBe('BUSY');
  });
});
