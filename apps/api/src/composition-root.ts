import type { Express } from 'express';
import type { DestinationStream } from 'pino';

import { createApp } from './app.js';
import type { AppConfig } from './config/env.js';
import type { PrismaClient } from './generated/prisma/client.js';
import { createPrismaClient } from './infrastructure/database/prisma-client.js';
import { createRepositories, type Repositories } from './infrastructure/database/repositories.js';
import {
  createPrismaUnitOfWork,
  type DatabaseClient,
} from './infrastructure/database/unit-of-work.js';
import { createDatabaseReadinessCheck, type ReadinessCheck } from './health/readiness.js';
import { createQueueProvider } from './infrastructure/queue/create-queue-provider.js';
import type { InMemoryQueueOptions } from './infrastructure/queue/in-memory-queue-provider.js';
import { createPostCommitPublisher } from './infrastructure/queue/post-commit-publisher.js';
import type { QueueProvider, ShutdownReport } from './infrastructure/queue/queue-provider.js';
import { AmbulanceService } from './modules/ambulances/ambulance-service.js';
import { BookingService } from './modules/bookings/application/booking-service.js';
import {
  DEFAULT_DISPATCH_OPTIONS,
  DispatchService,
  type DispatchOptions,
} from './modules/dispatch/application/dispatch-service.js';
import { NotificationConsumer } from './modules/notifications/notification-consumer.js';
import {
  DevelopmentNotificationProvider,
  type NotificationProvider,
} from './modules/notifications/notification-provider.js';
import { systemClock, type Clock } from './shared/clock.js';
import { createLogger, type Logger } from './shared/logging/logger.js';

export interface ApplicationOptions {
  clock?: Clock;
  logDestination?: DestinationStream;
  /** Replaces how repositories are built. Used by tests to inject failures. */
  createRepositories?: (db: DatabaseClient) => Repositories;
  /** Overrides retry and lock-wait settings for assignment. Used by tests. */
  dispatch?: Partial<DispatchOptions>;
  /** Overrides in-memory queue settings. Used by tests. */
  queue?: Partial<InMemoryQueueOptions>;
  /** Replaces the development notification provider. Used by tests. */
  notificationProvider?: NotificationProvider;
  /** Overrides the readiness check's wait for the database. Used by tests. */
  readinessTimeoutMs?: number;
}

export interface Application {
  app: Express;
  prisma: PrismaClient;
  logger: Logger;
  queue: QueueProvider;
  notificationProvider: NotificationProvider;
  /**
   * Graceful shutdown: the queue stops accepting events and drains running handlers within its
   * timeout, then the database connection closes. Undelivered events are reported, not hidden.
   */
  close(): Promise<ShutdownReport>;
}

/** Wires configuration, infrastructure, services and HTTP together. The only place that does. */
export function createApplication(
  config: AppConfig,
  options: ApplicationOptions = {},
): Application {
  const logger = createLogger(config.LOG_LEVEL, options.logDestination);
  const clock = options.clock ?? systemClock;

  // Created first, so an unsupported QUEUE_PROVIDER stops startup before anything else opens.
  const queue = createQueueProvider(config.QUEUE_PROVIDER, {
    clock,
    logger,
    ...(options.queue === undefined ? {} : { inMemory: options.queue }),
  });
  const notificationProvider =
    options.notificationProvider ?? new DevelopmentNotificationProvider(logger);
  new NotificationConsumer(notificationProvider, logger).register(queue);
  queue.start().catch((error: unknown) => {
    logger.error({ err: error }, 'Queue failed to start');
  });

  const prisma = createPrismaClient(config.DATABASE_URL);
  const unitOfWork = createPrismaUnitOfWork(
    prisma,
    options.createRepositories ?? createRepositories,
  );
  const events = createPostCommitPublisher(queue, logger);
  const readiness: ReadinessCheck = createDatabaseReadinessCheck(
    { ping: () => prisma.$queryRaw`SELECT 1` },
    logger,
    options.readinessTimeoutMs,
  );

  const app = createApp({
    config,
    logger,
    readiness,
    services: {
      bookings: new BookingService(unitOfWork, clock, events, {
        lockTimeoutMs: options.dispatch?.lockTimeoutMs ?? DEFAULT_DISPATCH_OPTIONS.lockTimeoutMs,
      }),
      dispatch: new DispatchService(unitOfWork, clock, events, options.dispatch),
      ambulances: new AmbulanceService(unitOfWork),
    },
  });

  return {
    app,
    prisma,
    logger,
    queue,
    notificationProvider,
    close: async () => {
      const report = await queue.stop();
      await prisma.$disconnect();
      return report;
    },
  };
}
