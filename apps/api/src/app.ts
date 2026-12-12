import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

import cors from 'cors';
import express, { type Express, type Request } from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import { pinoHttp, type HttpLogger } from 'pino-http';

import type { AppConfig } from './config/env.js';
import { createHealthRouter } from './health/health-routes.js';
import type { ReadinessCheck } from './health/readiness.js';
import { createAmbulanceRouter } from './modules/ambulances/ambulance-routes.js';
import type { AmbulanceService } from './modules/ambulances/ambulance-service.js';
import type { BookingService } from './modules/bookings/application/booking-service.js';
import { createBookingRouter } from './modules/bookings/http/booking-routes.js';
import type { DispatchService } from './modules/dispatch/application/dispatch-service.js';
import { createAssignmentRouter } from './modules/dispatch/http/assignment-routes.js';
import { AppError } from './shared/errors/app-error.js';
import {
  createErrorHandler,
  routeNotFoundHandler,
  sendError,
} from './shared/http/error-handler.js';
import type { Logger } from './shared/logging/logger.js';

export const REQUEST_BODY_LIMIT = '10kb';

export type HttpConfig = Pick<
  AppConfig,
  'CORS_ORIGIN' | 'RATE_LIMIT_WINDOW_MS' | 'RATE_LIMIT_MAX' | 'RATE_LIMIT_WRITE_MAX'
>;

export interface AppServices {
  bookings: BookingService;
  dispatch: DispatchService;
  ambulances: AmbulanceService;
}

export interface AppDependencies {
  config: HttpConfig;
  logger: Logger;
  services: AppServices;
  /** Backs GET /health. */
  readiness: ReadinessCheck;
}

/** Operational endpoint. Not one of the business routes, and not rate limited. */
export const HEALTH_PATH = '/health';

const WRITE_METHODS: ReadonlySet<string> = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function createApp({ config, logger, services, readiness }: AppDependencies): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('query parser', 'simple');

  app.use(createRequestLogger(logger));
  app.use(
    helmet({
      // The API only returns JSON; nothing it serves should ever load or frame content.
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: ["'none'"],
          frameAncestors: ["'none'"],
          baseUri: ["'none'"],
          formAction: ["'none'"],
        },
      },
    }),
  );
  // Registered before CORS and the rate limiters: orchestrator probes every few seconds must
  // neither be throttled nor use up the dashboard's request allowance.
  app.use(HEALTH_PATH, createHealthRouter(readiness));
  app.use(
    cors({
      origin: config.CORS_ORIGIN,
      methods: ['GET', 'POST', 'PATCH'],
      allowedHeaders: ['Content-Type'],
      exposedHeaders: ['X-Request-Id', 'Location'],
      maxAge: 600,
    }),
  );
  app.use(
    rateLimit({
      windowMs: config.RATE_LIMIT_WINDOW_MS,
      limit: config.RATE_LIMIT_MAX,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      handler: (_req, res) => {
        sendError(
          res,
          new AppError(429, 'RATE_LIMITED', 'Too many requests. Please try again later.'),
        );
      },
    }),
  );
  app.use(
    rateLimit({
      windowMs: config.RATE_LIMIT_WINDOW_MS,
      limit: config.RATE_LIMIT_WRITE_MAX,
      standardHeaders: false,
      legacyHeaders: false,
      skip: (req) => !WRITE_METHODS.has(req.method),
      handler: (_req, res) => {
        sendError(
          res,
          new AppError(429, 'RATE_LIMITED', 'Too many requests. Please try again later.'),
        );
      },
    }),
  );
  app.use(express.json({ limit: REQUEST_BODY_LIMIT, strict: true }));

  app.use('/bookings', createBookingRouter(services.bookings));
  app.use('/bookings', createAssignmentRouter(services.dispatch));
  app.use('/ambulances', createAmbulanceRouter(services.ambulances));

  app.use(routeNotFoundHandler);
  app.use(createErrorHandler(logger));
  return app;
}

/**
 * Logs one line per request with the request ID, method, status and duration only.
 * URLs are never logged: path parameters and query strings can carry personal data
 * (for example a mistyped request with a patient's name or phone number in the path).
 * Request and response bodies and headers are never logged either.
 */
function createRequestLogger(logger: Logger): HttpLogger {
  return pinoHttp({
    logger,
    genReqId: (_req: IncomingMessage, res: ServerResponse) => {
      const id = randomUUID();
      res.setHeader('X-Request-Id', id);
      return id;
    },
    serializers: {
      req: (req: Request) => ({ id: req.id, method: req.method }),
      res: (res: ServerResponse) => ({ statusCode: res.statusCode }),
    },
    customLogLevel: (_req, res, error) => {
      if (error !== undefined || res.statusCode >= 500) {
        return 'error';
      }
      return res.statusCode >= 400 ? 'warn' : 'info';
    },
    // Errors are logged once, safely, by the error handler.
    customAttributeKeys: { err: 'requestError' },
    // Health probes arrive every few seconds; a failing probe is logged by the readiness check.
    autoLogging: { ignore: (req: IncomingMessage) => req.url === HEALTH_PATH },
    wrapSerializers: false,
  });
}
