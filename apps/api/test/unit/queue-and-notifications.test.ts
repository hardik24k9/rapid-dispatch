import { Writable } from 'node:stream';

import type {
  BookingAssignedEvent,
  BookingCompletedEvent,
  DomainEvent,
} from '@rapid-dispatch/contracts';
import { describe, expect, it } from 'vitest';

import { createApplication } from '../../src/composition-root.js';
import { loadConfig } from '../../src/config/env.js';
import {
  QueueProviderNotImplementedError,
  createQueueProvider,
} from '../../src/infrastructure/queue/create-queue-provider.js';
import { InMemoryQueueProvider } from '../../src/infrastructure/queue/in-memory-queue-provider.js';
import { createPostCommitPublisher } from '../../src/infrastructure/queue/post-commit-publisher.js';
import {
  InvalidEventError,
  QueueClosedError,
  type Scheduler,
} from '../../src/infrastructure/queue/queue-provider.js';
import {
  NotificationConsumer,
  toNotification,
} from '../../src/modules/notifications/notification-consumer.js';
import {
  DevelopmentNotificationProvider,
  type NotificationProvider,
  type NotificationRecord,
} from '../../src/modules/notifications/notification-provider.js';
import { createLogger } from '../../src/shared/logging/logger.js';

const clock = { now: () => new Date('2026-12-12T09:00:00.000Z') };

function capturingLogger(): { logger: ReturnType<typeof createLogger>; lines: string[] } {
  const lines: string[] = [];
  const destination = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      lines.push(chunk.toString());
      callback();
    },
  });
  return { logger: createLogger('debug', destination), lines };
}

let counter = 0;
function uuid(): string {
  counter += 1;
  return `00000000-0000-4000-8000-${String(counter).padStart(12, '0')}`;
}

function assigned(overrides: Partial<BookingAssignedEvent> = {}): BookingAssignedEvent {
  return {
    type: 'BOOKING_ASSIGNED',
    eventId: uuid(),
    occurredAt: '2026-12-12T09:00:00.000Z',
    bookingId: uuid(),
    bookingStatus: 'ASSIGNED',
    priority: 'CRITICAL',
    ambulanceId: uuid(),
    ambulanceType: 'ALS',
    vehicleNumber: 'TS09ZZ0001',
    ...overrides,
  };
}

function completed(overrides: Partial<BookingCompletedEvent> = {}): BookingCompletedEvent {
  return {
    type: 'BOOKING_COMPLETED',
    eventId: uuid(),
    occurredAt: '2026-12-12T09:30:00.000Z',
    bookingId: uuid(),
    bookingStatus: 'COMPLETED',
    priority: 'URGENT',
    ambulanceId: uuid(),
    ...overrides,
  };
}

/** A promise with its resolve function, to hold a handler open until the test releases it. */
function gate(): { promise: Promise<void>; open: () => void } {
  let open = (): void => undefined;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

/** Scheduler whose timers fire only when the test says so. */
function manualScheduler(): Scheduler & { fireAll: () => void } {
  const timers = new Map<number, () => void>();
  let next = 0;
  return {
    setTimeout: (callback) => {
      next += 1;
      timers.set(next, callback);
      return next;
    },
    clearTimeout: (handle) => {
      timers.delete(handle as number);
    },
    fireAll: () => {
      for (const [id, callback] of [...timers]) {
        timers.delete(id);
        callback();
      }
    },
  };
}

describe('InMemoryQueueProvider: delivery', () => {
  it('delivers asynchronously and records the job', async () => {
    const { logger } = capturingLogger();
    const queue = new InMemoryQueueProvider(clock, logger);
    const received: DomainEvent[] = [];
    queue.subscribe('BOOKING_ASSIGNED', (event) => {
      received.push(event);
      return Promise.resolve();
    });
    await queue.start();
    const event = assigned();

    expect(await queue.publish(event)).toBe('enqueued');
    expect(received).toEqual([]); // publish() never runs handlers synchronously

    await queue.whenIdle();
    expect(received).toEqual([event]);
    expect(queue.getJob(event.eventId)).toEqual({
      id: event.eventId,
      type: 'BOOKING_ASSIGNED',
      status: 'succeeded',
      attempts: 1,
      createdAt: clock.now(),
      finishedAt: clock.now(),
      errorType: null,
    });
  });

  it('holds events published before start() until the queue starts', async () => {
    const queue = new InMemoryQueueProvider(clock, capturingLogger().logger);
    let delivered = 0;
    queue.subscribe('BOOKING_COMPLETED', () => {
      delivered += 1;
      return Promise.resolve();
    });
    const event = completed();
    await queue.publish(event);
    await Promise.resolve();
    expect(delivered).toBe(0);
    expect(queue.getJob(event.eventId)?.status).toBe('queued');

    await queue.start();
    await queue.whenIdle();
    expect(delivered).toBe(1);
  });

  it('does not report idle while events published before start() are waiting', async () => {
    const queue = new InMemoryQueueProvider(clock, capturingLogger().logger);
    const delivered: string[] = [];
    queue.subscribe('BOOKING_ASSIGNED', (event) => {
      delivered.push(event.eventId);
      return Promise.resolve();
    });
    const event = assigned();
    await queue.publish(event);

    let idle = false;
    const idlePromise = queue.whenIdle().then(() => {
      idle = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(idle).toBe(false);
    expect(delivered).toEqual([]);

    await queue.start();
    await idlePromise;
    expect(idle).toBe(true);
    expect(delivered).toEqual([event.eventId]);
    expect(queue.getJob(event.eventId)?.status).toBe('succeeded');
  });

  it('becomes idle when events waiting before start() are abandoned by stop()', async () => {
    const queue = new InMemoryQueueProvider(clock, capturingLogger().logger);
    queue.subscribe('BOOKING_ASSIGNED', () => Promise.resolve());
    await queue.publish(assigned());
    const idle = queue.whenIdle();
    await queue.stop();
    await expect(idle).resolves.toBeUndefined();
  });

  it('rejects an event that does not match its contract', async () => {
    const queue = new InMemoryQueueProvider(clock, capturingLogger().logger);
    const invalid = { ...completed(), patientName: 'Synthetic Patient' } as unknown as DomainEvent;
    await expect(queue.publish(invalid)).rejects.toBeInstanceOf(InvalidEventError);
  });

  it('delivers an event id only once', async () => {
    const queue = new InMemoryQueueProvider(clock, capturingLogger().logger);
    let delivered = 0;
    queue.subscribe('BOOKING_ASSIGNED', () => {
      delivered += 1;
      return Promise.resolve();
    });
    await queue.start();
    const event = assigned();

    expect(await queue.publish(event)).toBe('enqueued');
    expect(await queue.publish({ ...event })).toBe('duplicate');
    await queue.whenIdle();
    expect(await queue.publish(event)).toBe('duplicate');
    await queue.whenIdle();
    expect(delivered).toBe(1);
  });

  it('allows only one handler per event type', () => {
    const queue = new InMemoryQueueProvider(clock, capturingLogger().logger);
    queue.subscribe('BOOKING_ASSIGNED', () => Promise.resolve());
    expect(() => {
      queue.subscribe('BOOKING_ASSIGNED', () => Promise.resolve());
    }).toThrow(/already registered/);
  });
});

describe('InMemoryQueueProvider: failures', () => {
  it('records a handler failure without retrying and keeps processing other events', async () => {
    const { logger, lines } = capturingLogger();
    const queue = new InMemoryQueueProvider(clock, logger);
    const failing = assigned();
    const others = [assigned(), assigned(), completed()];
    const delivered: string[] = [];
    let failingCalls = 0;
    const handler = (event: DomainEvent): Promise<void> => {
      if (event.eventId === failing.eventId) {
        failingCalls += 1;
        return Promise.reject(new Error('Simulated provider outage'));
      }
      delivered.push(event.eventId);
      return Promise.resolve();
    };
    queue.subscribe('BOOKING_ASSIGNED', handler);
    queue.subscribe('BOOKING_COMPLETED', handler);
    await queue.start();

    await queue.publish(failing);
    for (const event of others) {
      await queue.publish(event);
    }
    await queue.whenIdle();

    expect(failingCalls).toBe(1);
    expect(queue.getJob(failing.eventId)).toMatchObject({
      status: 'failed',
      attempts: 1,
      errorType: 'Error',
    });
    expect(delivered.sort()).toEqual(others.map((event) => event.eventId).sort());
    const failureLog = lines.find((line) => line.includes('Event handler failed'));
    expect(failureLog).toContain(failing.eventId);
    expect(failureLog).not.toContain(failing.vehicleNumber);
  });

  it('does not let a slow handler hold up other events', async () => {
    const queue = new InMemoryQueueProvider(clock, capturingLogger().logger, { concurrency: 2 });
    const slow = gate();
    const slowEvent = assigned();
    const finished: string[] = [];
    queue.subscribe('BOOKING_ASSIGNED', async (event) => {
      if (event.eventId === slowEvent.eventId) {
        await slow.promise;
      }
      finished.push(event.eventId);
    });
    await queue.start();
    await queue.publish(slowEvent);
    const fast = [assigned(), assigned(), assigned()];
    for (const event of fast) {
      await queue.publish(event);
    }

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(finished).toEqual(fast.map((event) => event.eventId));

    slow.open();
    await queue.whenIdle();
    expect(finished).toHaveLength(4);
  });

  it('fails an event that has no handler, without affecting others', async () => {
    const queue = new InMemoryQueueProvider(clock, capturingLogger().logger);
    queue.subscribe('BOOKING_ASSIGNED', () => Promise.resolve());
    await queue.start();
    const orphan = completed();
    const handled = assigned();
    await queue.publish(orphan);
    await queue.publish(handled);
    await queue.whenIdle();
    expect(queue.getJob(orphan.eventId)).toMatchObject({
      status: 'failed',
      errorType: 'NoSubscriber',
    });
    expect(queue.getJob(handled.eventId)?.status).toBe('succeeded');
  });
});

describe('InMemoryQueueProvider: shutdown', () => {
  it('waits for running handlers, then stops accepting events', async () => {
    const queue = new InMemoryQueueProvider(clock, capturingLogger().logger);
    const started = gate();
    const running = gate();
    queue.subscribe('BOOKING_ASSIGNED', () => {
      started.open();
      return running.promise;
    });
    await queue.start();
    const event = assigned();
    await queue.publish(event);
    await started.promise;

    const stopping = queue.stop({ timeoutMs: 1_000 });
    await expect(queue.publish(assigned())).rejects.toBeInstanceOf(QueueClosedError);
    running.open();
    const report = await stopping;

    expect(report).toEqual({ succeeded: 1, failed: 0, abandoned: [] });
    expect(queue.getJob(event.eventId)?.status).toBe('succeeded');
  });

  it('reports handlers still running after the timeout as abandoned, never as delivered', async () => {
    const { logger, lines } = capturingLogger();
    const scheduler = manualScheduler();
    const queue = new InMemoryQueueProvider(clock, logger, { scheduler, concurrency: 1 });
    const stuck = gate();
    const started = gate();
    queue.subscribe('BOOKING_ASSIGNED', () => {
      started.open();
      return stuck.promise;
    });
    await queue.start();
    const running = assigned();
    const waiting = assigned();
    await queue.publish(running);
    await queue.publish(waiting);
    await started.promise;

    const stopping = queue.stop({ timeoutMs: 5_000 });
    scheduler.fireAll(); // the drain timeout elapses
    const report = await stopping;

    expect(report.succeeded).toBe(0);
    expect(report.abandoned.sort()).toEqual([running.eventId, waiting.eventId].sort());
    expect(queue.getJob(running.eventId)?.status).toBe('abandoned');
    expect(queue.getJob(waiting.eventId)?.status).toBe('abandoned');

    // The handler finishing later does not turn the event into "delivered".
    stuck.open();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(queue.getJob(running.eventId)?.status).toBe('abandoned');
    expect(lines.join('\n')).toContain('Queue stopped before every event was delivered');
  });

  it('reports events that never started as abandoned when stopped before start()', async () => {
    const queue = new InMemoryQueueProvider(clock, capturingLogger().logger);
    queue.subscribe('BOOKING_COMPLETED', () => Promise.resolve());
    const event = completed();
    await queue.publish(event);
    expect(await queue.stop()).toEqual({ succeeded: 0, failed: 0, abandoned: [event.eventId] });
  });

  it('can be stopped more than once', async () => {
    const queue = new InMemoryQueueProvider(clock, capturingLogger().logger);
    await queue.start();
    await queue.stop();
    expect(await queue.stop()).toEqual({ succeeded: 0, failed: 0, abandoned: [] });
  });
});

describe('queue provider selection', () => {
  const DATABASE_URL = 'postgresql://user:secret@localhost:5432/rapid_dispatch';

  it('defaults to the in-memory provider and accepts it explicitly', () => {
    expect(loadConfig({ DATABASE_URL }).QUEUE_PROVIDER).toBe('in-memory');
    expect(loadConfig({ DATABASE_URL, QUEUE_PROVIDER: 'in-memory' }).QUEUE_PROVIDER).toBe(
      'in-memory',
    );
    expect(
      createQueueProvider('in-memory', { clock, logger: capturingLogger().logger }),
    ).toBeInstanceOf(InMemoryQueueProvider);
  });

  it.each(['kafka', 'SQS', 'memory', ''])('rejects QUEUE_PROVIDER=%j', (value) => {
    expect(() => loadConfig({ DATABASE_URL, QUEUE_PROVIDER: value })).toThrow(/QUEUE_PROVIDER/);
  });

  it('accepts sqs in configuration but fails clearly when the provider is created', () => {
    expect(loadConfig({ DATABASE_URL, QUEUE_PROVIDER: 'sqs' }).QUEUE_PROVIDER).toBe('sqs');
    expect(() => createQueueProvider('sqs', { clock, logger: capturingLogger().logger })).toThrow(
      QueueProviderNotImplementedError,
    );
  });

  it('refuses to start the application with sqs, and never falls back to in-memory', () => {
    const config = loadConfig({ DATABASE_URL, QUEUE_PROVIDER: 'sqs', LOG_LEVEL: 'silent' });
    expect(() => createApplication(config)).toThrow(/Queue provider "sqs" is not implemented/);
  });
});

describe('post-commit publisher', () => {
  it('never throws, and logs the failure by event id and type only', async () => {
    const { logger, lines } = capturingLogger();
    const queue = new InMemoryQueueProvider(clock, logger);
    await queue.stop();
    const event = assigned({ vehicleNumber: 'TS09ZZ7777' });

    await expect(
      createPostCommitPublisher(queue, logger).publishCommitted(event),
    ).resolves.toBeUndefined();

    const failure = lines.find((line) => line.includes('could not be published'));
    expect(failure).toContain(event.eventId);
    expect(failure).toContain('BOOKING_ASSIGNED');
    expect(failure).not.toContain('TS09ZZ7777');
  });
});

describe('NotificationConsumer', () => {
  function recordingProvider(
    failWith?: Error,
  ): NotificationProvider & { sent: NotificationRecord[] } {
    const sent: NotificationRecord[] = [];
    return {
      sent,
      send: (notification) => {
        if (failWith !== undefined) {
          return Promise.reject(failWith);
        }
        sent.push(notification);
        return Promise.resolve();
      },
    };
  }

  it('turns both event types into id-only notifications through the subscriber interface', async () => {
    const queue = new InMemoryQueueProvider(clock, capturingLogger().logger);
    const provider = recordingProvider();
    new NotificationConsumer(provider, capturingLogger().logger).register(queue);
    await queue.start();
    const events = [assigned(), completed()];
    for (const event of events) {
      await queue.publish(event);
    }
    await queue.whenIdle();

    expect(provider.sent).toEqual(events.map(toNotification));
    for (const notification of provider.sent) {
      expect(Object.keys(notification).sort()).toEqual(
        ['ambulanceId', 'bookingId', 'eventId', 'eventType', 'occurredAt', 'priority'].sort(),
      );
    }
  });

  it('skips an event id it has already notified, so redelivery is harmless', async () => {
    const provider = recordingProvider();
    const consumer = new NotificationConsumer(provider, capturingLogger().logger);
    const event = completed();
    await consumer.handle(event);
    await consumer.handle({ ...event });
    expect(provider.sent).toHaveLength(1);
  });

  /** A provider whose send() stays open until the test settles it. */
  function heldProvider(): NotificationProvider & {
    calls: NotificationRecord[];
    succeed: () => void;
    fail: (error: Error) => void;
  } {
    const calls: NotificationRecord[] = [];
    let succeed = (): void => undefined;
    let fail: (error: Error) => void = () => undefined;
    return {
      calls,
      send: (notification) => {
        calls.push(notification);
        return new Promise<void>((resolve, reject) => {
          succeed = resolve;
          fail = reject;
        });
      },
      succeed: () => {
        succeed();
      },
      fail: (error) => {
        fail(error);
      },
    };
  }

  it('sends once when the same event is handled twice at the same time', async () => {
    const provider = heldProvider();
    const consumer = new NotificationConsumer(provider, capturingLogger().logger);
    const event = assigned();

    const first = consumer.handle(event);
    const second = consumer.handle({ ...event });
    await new Promise((resolve) => setImmediate(resolve));
    expect(provider.calls).toHaveLength(1);

    provider.succeed();
    await expect(Promise.all([first, second])).resolves.toEqual([undefined, undefined]);
    expect(provider.calls).toHaveLength(1);

    await consumer.handle(event); // already delivered
    expect(provider.calls).toHaveLength(1);
  });

  it('fails both concurrent deliveries when the single send fails, and stays retryable', async () => {
    const provider = heldProvider();
    const consumer = new NotificationConsumer(provider, capturingLogger().logger);
    const event = completed();

    const first = consumer.handle(event);
    const second = consumer.handle({ ...event });
    await new Promise((resolve) => setImmediate(resolve));
    expect(provider.calls).toHaveLength(1);

    provider.fail(new Error('Provider unavailable'));
    const outcomes = await Promise.allSettled([first, second]);
    expect(outcomes.map((outcome) => outcome.status)).toEqual(['rejected', 'rejected']);

    // Not marked as delivered: a later delivery sends again.
    const retry = consumer.handle(event);
    await new Promise((resolve) => setImmediate(resolve));
    expect(provider.calls).toHaveLength(2);
    provider.succeed();
    await expect(retry).resolves.toBeUndefined();
  });

  it('does not stay blocked after a provider throws synchronously', async () => {
    let calls = 0;
    const provider: NotificationProvider = {
      send: () => {
        calls += 1;
        if (calls === 1) {
          throw new Error('Synchronous provider failure');
        }
        return Promise.resolve();
      },
    };
    const consumer = new NotificationConsumer(provider, capturingLogger().logger);
    const event = assigned();
    await expect(consumer.handle(event)).rejects.toThrow('Synchronous provider failure');
    await consumer.handle(event);
    expect(calls).toBe(2);
  });

  it('rejects an invalid event and sends nothing', async () => {
    const provider = recordingProvider();
    const consumer = new NotificationConsumer(provider, capturingLogger().logger);
    const invalid = { ...completed(), bookingId: 'not-a-uuid' } as DomainEvent;
    await expect(consumer.handle(invalid)).rejects.toBeInstanceOf(InvalidEventError);
    expect(provider.sent).toEqual([]);
  });

  it('lets a provider failure surface to the queue, and does not remember the event as sent', async () => {
    const failing = recordingProvider(new Error('Provider unavailable'));
    const consumer = new NotificationConsumer(failing, capturingLogger().logger);
    const event = assigned();
    await expect(consumer.handle(event)).rejects.toThrow('Provider unavailable');

    // A later redelivery (for example by a future SQS adapter) would still be attempted.
    const provider = recordingProvider();
    const retryConsumer = new NotificationConsumer(provider, capturingLogger().logger);
    await retryConsumer.handle(event);
    expect(provider.sent).toHaveLength(1);
  });

  it('logs development notifications by id only', async () => {
    const { logger, lines } = capturingLogger();
    const provider = new DevelopmentNotificationProvider(logger);
    const event = assigned({ vehicleNumber: 'TS09ZZ8888' });
    await provider.send(toNotification(event));
    expect(provider.sent).toEqual([toNotification(event)]);
    const line = lines.find((entry) => entry.includes('Notification recorded'));
    expect(line).toContain(event.eventId);
    expect(line).toContain(event.bookingId);
    expect(line).not.toContain('TS09ZZ8888');
  });
});
