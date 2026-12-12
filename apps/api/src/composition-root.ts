import type { DestinationStream } from 'pino';
import type { Express } from 'express';

import { createApp } from './app.js';
import type { AppConfig } from './config/env.js';
import type { PrismaClient } from './generated/prisma/client.js';
import { createPrismaClient } from './infrastructure/database/prisma-client.js';
import { createRepositories, type Repositories } from './infrastructure/database/repositories.js';
import {
  createPrismaUnitOfWork,
  type DatabaseClient,
} from './infrastructure/database/unit-of-work.js';
import { AmbulanceService } from './modules/ambulances/ambulance-service.js';
import { BookingService } from './modules/bookings/application/booking-service.js';
import { AssignmentService } from './modules/dispatch/application/assignment-service.js';
import { systemClock, type Clock } from './shared/clock.js';
import { createLogger, type Logger } from './shared/logging/logger.js';

export interface ApplicationOptions {
  clock?: Clock;
  logDestination?: DestinationStream;
  /** Replaces how repositories are built. Used by tests to inject failures. */
  createRepositories?: (db: DatabaseClient) => Repositories;
}

export interface Application {
  app: Express;
  prisma: PrismaClient;
  logger: Logger;
  close(): Promise<void>;
}

/** Wires configuration, infrastructure, services and HTTP together. The only place that does. */
export function createApplication(
  config: AppConfig,
  options: ApplicationOptions = {},
): Application {
  const logger = createLogger(config.LOG_LEVEL, options.logDestination);
  const prisma = createPrismaClient(config.DATABASE_URL);
  const clock = options.clock ?? systemClock;
  const unitOfWork = createPrismaUnitOfWork(
    prisma,
    options.createRepositories ?? createRepositories,
  );

  const app = createApp({
    config,
    logger,
    services: {
      bookings: new BookingService(unitOfWork, clock),
      assignments: new AssignmentService(unitOfWork, clock),
      ambulances: new AmbulanceService(unitOfWork),
    },
  });

  return {
    app,
    prisma,
    logger,
    close: () => prisma.$disconnect(),
  };
}
