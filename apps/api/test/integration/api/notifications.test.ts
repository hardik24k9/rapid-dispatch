import { bookingAssignedEventSchema, type DomainEvent } from '@rapid-dispatch/contracts';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { createRepositories } from '../../../src/infrastructure/database/repositories.js';
import type {
  NotificationProvider,
  NotificationRecord,
} from '../../../src/modules/notifications/notification-provider.js';
import {
  createBooking,
  createTestApplication,
  expectNoPatientDataInLogs,
  insertAmbulance,
  type TestApplication,
} from '../support/api-test-app.js';
import { createTestPool, truncateAllTables } from '../support/test-database.js';

const PICKUP = { pickupLatitude: 17.4375, pickupLongitude: 78.4482 };
const BEGUMPET = { latitude: 17.4447, longitude: 78.4664 };
const UPPAL = { latitude: 17.4058, longitude: 78.5591 };

/** Records notifications; can be told to fail or to hold deliveries open. */
class TestNotificationProvider implements NotificationProvider {
  readonly sent: NotificationRecord[] = [];
  failWith: Error | undefined;
  hold: Promise<void> | undefined;

  async send(notification: NotificationRecord): Promise<void> {
    if (this.hold !== undefined) {
      await this.hold;
    }
    if (this.failWith !== undefined) {
      throw this.failWith;
    }
    this.sent.push(notification);
  }
}

const pool = createTestPool();
const provider = new TestNotificationProvider();
const application = createTestApplication({ notificationProvider: provider });
const { app, prisma, queue } = application;
const extraApplications: TestApplication[] = [];

beforeEach(async () => {
  await truncateAllTables(pool);
  provider.sent.length = 0;
  provider.failWith = undefined;
  provider.hold = undefined;
});

afterAll(async () => {
  await application.close();
  await Promise.all(extraApplications.map((extra) => extra.close()));
  await pool.end();
});

function track(extra: TestApplication): TestApplication {
  extraApplications.push(extra);
  return extra;
}

async function historyEntryId(
  bookingId: string,
  toStatus: 'ASSIGNED' | 'COMPLETED',
): Promise<string> {
  const entry = await prisma.bookingStatusHistory.findFirstOrThrow({
    where: { bookingId, toStatus },
  });
  return entry.id;
}

async function assignedBooking(target = app): Promise<{ bookingId: string; ambulanceId: string }> {
  const ambulanceId = await insertAmbulance(application, { type: 'ALS', ...BEGUMPET });
  const bookingId = await createBooking(target, { priority: 'CRITICAL', ...PICKUP });
  await request(target).post(`/bookings/${bookingId}/assign`).expect(200);
  return { bookingId, ambulanceId };
}

async function moveTo(target: typeof app, bookingId: string, statuses: string[]): Promise<void> {
  for (const status of statuses) {
    await request(target).patch(`/bookings/${bookingId}/status`).send({ status }).expect(200);
  }
}

describe('events after commit', () => {
  it('notifies BOOKING_ASSIGNED for an automatic assignment, keyed by the committed history entry', async () => {
    const { bookingId, ambulanceId } = await assignedBooking();
    await queue.whenIdle();

    const eventId = await historyEntryId(bookingId, 'ASSIGNED');
    expect(provider.sent).toEqual([
      {
        eventId,
        eventType: 'BOOKING_ASSIGNED',
        bookingId,
        ambulanceId,
        priority: 'CRITICAL',
        occurredAt: (
          await prisma.booking.findUniqueOrThrow({ where: { id: bookingId } })
        ).assignedAt?.toISOString(),
      },
    ]);
    expect(queue.getJob(eventId)).toMatchObject({
      type: 'BOOKING_ASSIGNED',
      status: 'succeeded',
      attempts: 1,
    });
  });

  it('notifies BOOKING_ASSIGNED for a dispatcher-selected ambulance', async () => {
    const ambulanceId = await insertAmbulance(application, { ...UPPAL });
    const bookingId = await createBooking(app, { priority: 'URGENT', ...PICKUP });
    await request(app).post(`/bookings/${bookingId}/assign`).send({ ambulanceId }).expect(200);
    await queue.whenIdle();

    expect(provider.sent.map((n) => [n.eventType, n.bookingId, n.ambulanceId])).toEqual([
      ['BOOKING_ASSIGNED', bookingId, ambulanceId],
    ]);
  });

  it('notifies BOOKING_COMPLETED when a booking completes', async () => {
    const { bookingId, ambulanceId } = await assignedBooking();
    await moveTo(app, bookingId, ['EN_ROUTE', 'AT_PICKUP', 'TO_HOSPITAL', 'COMPLETED']);
    await queue.whenIdle();

    const completedEventId = await historyEntryId(bookingId, 'COMPLETED');
    expect(provider.sent.map((n) => n.eventType)).toEqual([
      'BOOKING_ASSIGNED',
      'BOOKING_COMPLETED',
    ]);
    expect(provider.sent[1]).toMatchObject({ eventId: completedEventId, bookingId, ambulanceId });
  });

  it('sends nothing for creation, intermediate status changes or cancellation', async () => {
    const requestedOnly = await createBooking(app, PICKUP);
    await moveTo(app, requestedOnly, ['CANCELLED']);
    const { bookingId } = await assignedBooking();
    await moveTo(app, bookingId, ['EN_ROUTE', 'AT_PICKUP', 'CANCELLED']);
    await queue.whenIdle();

    expect(provider.sent.map((n) => n.eventType)).toEqual(['BOOKING_ASSIGNED']);
  });

  it('carries identifiers only: no patient details or pickup coordinates', async () => {
    const { bookingId } = await assignedBooking();
    await moveTo(app, bookingId, ['EN_ROUTE', 'AT_PICKUP', 'TO_HOSPITAL', 'COMPLETED']);
    await queue.whenIdle();

    const serialized = JSON.stringify(provider.sent);
    for (const forbidden of ['Sentinel', '90000', '17.4375', '78.4482']) {
      expect(serialized).not.toContain(forbidden);
    }
    expectNoPatientDataInLogs(application.logs);
    expect(application.logs.join('\n')).not.toMatch(/17\.4375|78\.4482/);
  });
});

describe('no event without a commit', () => {
  const failingRepositories = (
    db: Parameters<typeof createRepositories>[0],
  ): ReturnType<typeof createRepositories> => {
    const repositories = createRepositories(db);
    return {
      ...repositories,
      bookings: {
        ...repositories.bookings,
        appendHistory: () => Promise.reject(new Error('Simulated failure while writing history')),
      },
    };
  };

  it('publishes nothing when the assignment transaction rolls back', async () => {
    const failingProvider = new TestNotificationProvider();
    const failing = track(
      createTestApplication({
        createRepositories: failingRepositories,
        notificationProvider: failingProvider,
      }),
    );
    await insertAmbulance(application, { ...BEGUMPET });
    const bookingId = await createBooking(app, PICKUP);

    await request(failing.app).post(`/bookings/${bookingId}/assign`).expect(500);
    await failing.queue.whenIdle();

    expect(failingProvider.sent).toEqual([]);
    expect((await prisma.booking.findUniqueOrThrow({ where: { id: bookingId } })).status).toBe(
      'REQUESTED',
    );
  });

  it('publishes nothing when the completion transaction rolls back', async () => {
    const failingProvider = new TestNotificationProvider();
    const failing = track(
      createTestApplication({
        createRepositories: failingRepositories,
        notificationProvider: failingProvider,
      }),
    );
    const { bookingId } = await assignedBooking();
    await moveTo(app, bookingId, ['EN_ROUTE', 'AT_PICKUP', 'TO_HOSPITAL']);

    await request(failing.app)
      .patch(`/bookings/${bookingId}/status`)
      .send({ status: 'COMPLETED' })
      .expect(500);
    await failing.queue.whenIdle();

    expect(failingProvider.sent).toEqual([]);
  });

  it('publishes nothing when an assignment is refused', async () => {
    const bookingId = await createBooking(app, PICKUP);
    await request(app).post(`/bookings/${bookingId}/assign`).expect(409);
    await queue.whenIdle();
    expect(provider.sent).toEqual([]);
  });

  it('publishes exactly one assignment event when bookings compete for one ambulance', async () => {
    await insertAmbulance(application, { ...BEGUMPET });
    const bookingIds = await Promise.all([createBooking(app, PICKUP), createBooking(app, PICKUP)]);
    const responses = await Promise.all(
      bookingIds.map((id) => request(app).post(`/bookings/${id}/assign`)),
    );
    await queue.whenIdle();

    expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(provider.sent).toHaveLength(1);
  });
});

describe('notification failures never undo committed changes', () => {
  it('keeps the assignment and returns 200 when notification delivery fails', async () => {
    provider.failWith = new Error('Simulated notification outage');
    const { bookingId, ambulanceId } = await assignedBooking();
    await queue.whenIdle();

    expect((await prisma.booking.findUniqueOrThrow({ where: { id: bookingId } })).status).toBe(
      'ASSIGNED',
    );
    expect((await prisma.ambulance.findUniqueOrThrow({ where: { id: ambulanceId } })).status).toBe(
      'BUSY',
    );
    const eventId = await historyEntryId(bookingId, 'ASSIGNED');
    expect(queue.getJob(eventId)).toMatchObject({ status: 'failed', attempts: 1 });
    const failureLog = application.logs.find((line) => line.includes('Event handler failed'));
    expect(failureLog).toContain(eventId);
    expectNoPatientDataInLogs(application.logs);
  });

  it('keeps the completion and releases the ambulance when notification delivery fails', async () => {
    const { bookingId, ambulanceId } = await assignedBooking();
    await moveTo(app, bookingId, ['EN_ROUTE', 'AT_PICKUP', 'TO_HOSPITAL']);
    await queue.whenIdle();
    provider.failWith = new Error('Simulated notification outage');

    await moveTo(app, bookingId, ['COMPLETED']);
    await queue.whenIdle();

    expect((await prisma.booking.findUniqueOrThrow({ where: { id: bookingId } })).status).toBe(
      'COMPLETED',
    );
    expect((await prisma.ambulance.findUniqueOrThrow({ where: { id: ambulanceId } })).status).toBe(
      'AVAILABLE',
    );
    expect(queue.getJob(await historyEntryId(bookingId, 'COMPLETED'))?.status).toBe('failed');
  });

  it('keeps the assignment and returns 200 when the event cannot even be published', async () => {
    const closedProvider = new TestNotificationProvider();
    const closed = track(createTestApplication({ notificationProvider: closedProvider }));
    await closed.queue.stop();
    const { bookingId } = await assignedBooking(closed.app);

    expect((await prisma.booking.findUniqueOrThrow({ where: { id: bookingId } })).status).toBe(
      'ASSIGNED',
    );
    expect(closedProvider.sent).toEqual([]);
    expect(closed.logs.join('\n')).toContain('could not be published after commit');
    expectNoPatientDataInLogs(closed.logs);
  });
});

describe('duplicates', () => {
  it('delivers a committed event once even if it is published again', async () => {
    const { bookingId } = await assignedBooking();
    await queue.whenIdle();
    const [notification] = provider.sent;
    if (notification === undefined) {
      throw new Error('Expected an assignment notification.');
    }
    const booking = await prisma.booking.findUniqueOrThrow({
      where: { id: bookingId },
      include: { ambulance: true },
    });
    const replay: DomainEvent = bookingAssignedEventSchema.parse({
      type: 'BOOKING_ASSIGNED',
      eventId: notification.eventId,
      occurredAt: notification.occurredAt,
      bookingId,
      bookingStatus: 'ASSIGNED',
      priority: booking.priority,
      ambulanceId: notification.ambulanceId,
      ambulanceType: booking.ambulance?.type,
      vehicleNumber: booking.ambulance?.vehicleNumber,
    });

    expect(await queue.publish(replay)).toBe('duplicate');
    await queue.whenIdle();
    expect(provider.sent).toHaveLength(1);
  });
});

describe('shutdown', () => {
  it('drains a running delivery before stopping, then closes the database connection', async () => {
    const slowProvider = new TestNotificationProvider();
    let release = (): void => undefined;
    slowProvider.hold = new Promise((resolve) => {
      release = resolve;
    });
    const slow = createTestApplication({
      notificationProvider: slowProvider,
      queue: { stopTimeoutMs: 2_000 },
    });
    const { bookingId } = await assignedBooking(slow.app);
    setTimeout(release, 50);

    const report = await slow.close();

    expect(report).toEqual({ succeeded: 1, failed: 0, abandoned: [] });
    expect(slowProvider.sent.map((n) => n.bookingId)).toEqual([bookingId]);
  });

  it('reports a delivery that outlives the drain timeout as abandoned, not delivered', async () => {
    const stuckProvider = new TestNotificationProvider();
    stuckProvider.hold = new Promise(() => undefined); // never finishes
    const stuck = createTestApplication({
      notificationProvider: stuckProvider,
      queue: { stopTimeoutMs: 100 },
    });
    const { bookingId } = await assignedBooking(stuck.app);
    const eventId = await historyEntryId(bookingId, 'ASSIGNED');
    await new Promise((resolve) => setTimeout(resolve, 20));

    const report = await stuck.close();

    expect(report).toEqual({ succeeded: 0, failed: 0, abandoned: [eventId] });
    expect(stuck.queue.getJob(eventId)?.status).toBe('abandoned');
    expect(stuckProvider.sent).toEqual([]);
    expect(stuck.logs.join('\n')).toContain('Queue stopped before every event was delivered');
    // The committed assignment is unaffected by the undelivered notification.
    expect((await prisma.booking.findUniqueOrThrow({ where: { id: bookingId } })).status).toBe(
      'ASSIGNED',
    );
  });
});
