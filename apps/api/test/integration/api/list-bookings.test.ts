import {
  MAX_PAGE,
  MAX_PAGE_SIZE,
  apiErrorResponseSchema,
  bookingListResponseSchema,
  type BookingPriority,
  type BookingStatus,
} from '@rapid-dispatch/contracts';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApplication, insertAmbulance, insertBooking } from '../support/api-test-app.js';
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

async function list(query = ''): Promise<ReturnType<typeof bookingListResponseSchema.parse>> {
  const response = await request(app).get(`/bookings${query}`).expect(200);
  return bookingListResponseSchema.parse(response.body);
}

/** Inserts one booking in every status; returns ids keyed by status. */
async function insertOneOfEachStatus(): Promise<Record<BookingStatus, string>> {
  const ids: Partial<Record<BookingStatus, string>> = {};
  ids.REQUESTED = await insertBooking(application, { status: 'REQUESTED' });
  for (const status of [
    'ASSIGNED',
    'EN_ROUTE',
    'AT_PICKUP',
    'TO_HOSPITAL',
    'COMPLETED',
    'CANCELLED',
  ] as const) {
    const ambulanceId = await insertAmbulance(application, { status: 'BUSY' });
    ids[status] = await insertBooking(application, { status, ambulanceId });
  }
  return ids as Record<BookingStatus, string>;
}

describe('GET /bookings filters', () => {
  it('excludes COMPLETED and CANCELLED bookings by default', async () => {
    const ids = await insertOneOfEachStatus();
    const { data, meta } = await list();

    expect(data.map((booking) => booking.status).sort()).toEqual(
      ['ASSIGNED', 'AT_PICKUP', 'EN_ROUTE', 'REQUESTED', 'TO_HOSPITAL'].sort(),
    );
    expect(data.map((booking) => booking.id)).not.toContain(ids.COMPLETED);
    expect(data.map((booking) => booking.id)).not.toContain(ids.CANCELLED);
    expect(meta.total).toBe(5);
  });

  it.each(['COMPLETED', 'CANCELLED'] as const)(
    'returns %s bookings when asked for explicitly',
    async (status) => {
      const ids = await insertOneOfEachStatus();
      const { data, meta } = await list(`?status=${status}`);
      expect(data.map((booking) => booking.id)).toEqual([ids[status]]);
      expect(data[0]?.ambulance).not.toBeNull();
      expect(meta.total).toBe(1);
    },
  );

  it('filters by an active status', async () => {
    const ids = await insertOneOfEachStatus();
    const { data } = await list('?status=EN_ROUTE');
    expect(data.map((booking) => booking.id)).toEqual([ids.EN_ROUTE]);
  });

  it('filters by priority, combined with the default or an explicit status', async () => {
    await insertBooking(application, { status: 'REQUESTED', priority: 'URGENT' });
    await insertBooking(application, { status: 'REQUESTED', priority: 'NORMAL' });
    const ambulanceId = await insertAmbulance(application);
    await insertBooking(application, { status: 'COMPLETED', priority: 'URGENT', ambulanceId });

    expect((await list('?priority=URGENT')).meta.total).toBe(1);
    expect((await list('?priority=URGENT&status=COMPLETED')).meta.total).toBe(1);
    expect((await list('?priority=CRITICAL')).data).toEqual([]);
  });
});

describe('GET /bookings ordering', () => {
  it('orders by priority, then oldest first, then id', async () => {
    const at = (time: string): Date => new Date(`2026-12-12T${time}.000Z`);
    const inserted: { id: string; priority: BookingPriority; createdAt: Date }[] = [];
    for (const [priority, time] of [
      ['NORMAL', '09:00:00'],
      ['CRITICAL', '09:05:00'],
      ['URGENT', '09:01:00'],
      ['CRITICAL', '09:02:00'],
      ['NORMAL', '08:59:00'],
      ['URGENT', '09:01:00'],
      ['CRITICAL', '09:02:00'],
    ] as const) {
      const createdAt = at(time);
      inserted.push({
        id: await insertBooking(application, { status: 'REQUESTED', priority, createdAt }),
        priority,
        createdAt,
      });
    }

    const rank: Record<BookingPriority, number> = { CRITICAL: 0, URGENT: 1, NORMAL: 2 };
    const expected = [...inserted]
      .sort(
        (a, b) =>
          rank[a.priority] - rank[b.priority] ||
          a.createdAt.getTime() - b.createdAt.getTime() ||
          (a.id < b.id ? -1 : 1),
      )
      .map((booking) => booking.id);

    const { data } = await list('?limit=100');
    expect(data.map((booking) => booking.id)).toEqual(expected);
    expect(data.map((booking) => booking.priority)).toEqual([
      'CRITICAL',
      'CRITICAL',
      'CRITICAL',
      'URGENT',
      'URGENT',
      'NORMAL',
      'NORMAL',
    ]);
  });

  it('returns the same order on every request', async () => {
    const createdAt = new Date('2026-12-12T10:00:00.000Z');
    for (let index = 0; index < 6; index += 1) {
      await insertBooking(application, { status: 'REQUESTED', priority: 'URGENT', createdAt });
    }
    const first = (await list()).data.map((booking) => booking.id);
    const second = (await list()).data.map((booking) => booking.id);
    expect(second).toEqual(first);
    expect(first).toEqual([...first].sort());
  });
});

describe('GET /bookings pagination', () => {
  it('pages through results with consistent metadata and no overlap', async () => {
    for (let index = 0; index < 5; index += 1) {
      await insertBooking(application, {
        status: 'REQUESTED',
        createdAt: new Date(Date.UTC(2026, 11, 12, 10, index)),
      });
    }

    const first = await list('?page=1&limit=2');
    const second = await list('?page=2&limit=2');
    const third = await list('?page=3&limit=2');

    expect(first.meta).toEqual({ page: 1, limit: 2, total: 5, totalPages: 3 });
    expect(second.meta).toEqual({ page: 2, limit: 2, total: 5, totalPages: 3 });
    expect(third.data).toHaveLength(1);
    const ids = [...first.data, ...second.data, ...third.data].map((booking) => booking.id);
    expect(new Set(ids).size).toBe(5);
  });

  it('uses page 1 and 20 items per page by default', async () => {
    const { meta } = await list();
    expect(meta).toEqual({ page: 1, limit: 20, total: 0, totalPages: 0 });
  });

  it('returns an empty page past the end', async () => {
    await insertBooking(application, { status: 'REQUESTED' });
    const { data, meta } = await list('?page=5&limit=10');
    expect(data).toEqual([]);
    expect(meta).toEqual({ page: 5, limit: 10, total: 1, totalPages: 1 });
  });

  it('accepts the largest allowed page', async () => {
    await insertBooking(application, { status: 'REQUESTED' });
    const { data, meta } = await list(`?page=${String(MAX_PAGE)}&limit=${String(MAX_PAGE_SIZE)}`);
    expect(data).toEqual([]);
    expect(meta).toEqual({ page: MAX_PAGE, limit: MAX_PAGE_SIZE, total: 1, totalPages: 1 });
  });

  it.each([
    [`page=${String(MAX_PAGE + 1)}`],
    ['page=2147483648'],
    ['page=9007199254740993'],
    [`page=${'9'.repeat(30)}`],
    ['page=1e3'],
    [`limit=${'9'.repeat(30)}`],
    [`page=${'9'.repeat(30)}&limit=${'9'.repeat(30)}`],
  ])('rejects the oversized query %s with 400, not a database error', async (query) => {
    const response = await request(app).get(`/bookings?${query}`);
    expect(response.status).toBe(400);
    const { error } = apiErrorResponseSchema.parse(response.body);
    expect(error.code).toBe('VALIDATION_ERROR');
    expect(application.logs.join('\n')).not.toContain('Request failed');
  });

  it.each([
    ['page=0'],
    ['limit=0'],
    ['limit=101'],
    ['page=abc'],
    ['status=UNKNOWN'],
    ['priority=low'],
    ['status=REQUESTED&status=ASSIGNED'],
    ['sort=createdAt'],
  ])('rejects the query %s with 400', async (query) => {
    const response = await request(app).get(`/bookings?${query}`).expect(400);
    expect(apiErrorResponseSchema.parse(response.body).error.code).toBe('VALIDATION_ERROR');
  });
});
