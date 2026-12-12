import { Writable } from 'node:stream';

import { apiErrorResponseSchema } from '@rapid-dispatch/contracts';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { createApp, type AppServices, type HttpConfig } from '../../src/app.js';
import { AppError } from '../../src/shared/errors/app-error.js';
import { createLogger } from '../../src/shared/logging/logger.js';

const ALLOWED_ORIGIN = 'http://localhost:4173';
const BOOKING_ID = '7f9c2f61-7a1d-4bb8-9a51-2f5e8f9c1a00';

const validBooking = {
  patientName: 'Unit Synthetic Patient',
  patientPhone: '+91 90000 55555',
  pickupLatitude: 17.4,
  pickupLongitude: 78.4,
  destinationHospital: 'Synthetic Hospital',
  priority: 'NORMAL',
};

function fail(error: unknown): () => Promise<never> {
  return () => Promise.reject(error instanceof Error ? error : new Error(String(error)));
}

/** Services that fail in a chosen way, so the HTTP layer can be tested without a database. */
function stubServices(overrides: Partial<Record<string, () => Promise<never>>> = {}): AppServices {
  const unexpected = fail(new Error('Not expected in this test'));
  return {
    bookings: {
      createBooking: overrides['createBooking'] ?? unexpected,
      listBookings: overrides['listBookings'] ?? unexpected,
      getBooking: overrides['getBooking'] ?? unexpected,
      updateStatus: overrides['updateStatus'] ?? unexpected,
    },
    dispatch: { assign: overrides['assign'] ?? unexpected },
    ambulances: { listAmbulances: overrides['listAmbulances'] ?? unexpected },
  } as unknown as AppServices;
}

function buildApp(options: { services?: AppServices; config?: Partial<HttpConfig> } = {}): {
  app: ReturnType<typeof createApp>;
  logs: string[];
} {
  const logs: string[] = [];
  const destination = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      logs.push(chunk.toString());
      callback();
    },
  });
  const app = createApp({
    config: {
      CORS_ORIGIN: [ALLOWED_ORIGIN],
      RATE_LIMIT_WINDOW_MS: 60_000,
      RATE_LIMIT_MAX: 1_000,
      RATE_LIMIT_WRITE_MAX: 1_000,
      ...options.config,
    },
    logger: createLogger('info', destination),
    services: options.services ?? stubServices(),
    readiness: { isReady: () => Promise.resolve(true) },
  });
  return { app, logs };
}

function errorOf(
  response: request.Response,
): ReturnType<typeof apiErrorResponseSchema.parse>['error'] {
  return apiErrorResponseSchema.parse(response.body).error;
}

describe('security headers', () => {
  it('sets a strict CSP and standard hardening headers, and hides the framework', async () => {
    const { app } = buildApp();
    const response = await request(app).get('/unknown');

    expect(response.headers['content-security-policy']).toBe(
      "default-src 'none';frame-ancestors 'none';base-uri 'none';form-action 'none'",
    );
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(response.headers['x-powered-by']).toBeUndefined();
    expect(response.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('CORS', () => {
  it('allows the configured origin', async () => {
    const { app } = buildApp();
    const response = await request(app)
      .options('/bookings')
      .set('Origin', ALLOWED_ORIGIN)
      .set('Access-Control-Request-Method', 'POST');
    expect(response.status).toBe(204);
    expect(response.headers['access-control-allow-origin']).toBe(ALLOWED_ORIGIN);
  });

  it('does not allow other origins', async () => {
    const { app } = buildApp();
    const response = await request(app)
      .options('/bookings')
      .set('Origin', 'https://evil.example')
      .set('Access-Control-Request-Method', 'POST');
    expect(response.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('error responses', () => {
  it('returns 404 ROUTE_NOT_FOUND for unknown routes', async () => {
    const { app } = buildApp();
    const response = await request(app).delete('/bookings').expect(404);
    expect(errorOf(response)).toEqual({ code: 'ROUTE_NOT_FOUND', message: 'Route not found.' });
  });

  it('returns 400 MALFORMED_JSON for an unparseable body', async () => {
    const { app } = buildApp();
    const response = await request(app)
      .post('/bookings')
      .set('Content-Type', 'application/json')
      .send('{"patientName": ')
      .expect(400);
    expect(errorOf(response).code).toBe('MALFORMED_JSON');
  });

  it('returns 413 PAYLOAD_TOO_LARGE above the 10 KB body limit', async () => {
    const { app } = buildApp();
    const response = await request(app)
      .post('/bookings')
      .send({ ...validBooking, patientName: 'x'.repeat(11 * 1024) })
      .expect(413);
    expect(errorOf(response).code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('returns 400 VALIDATION_ERROR when the body is not JSON', async () => {
    const { app } = buildApp();
    const response = await request(app)
      .post('/bookings')
      .set('Content-Type', 'text/plain')
      .send('hello')
      .expect(400);
    expect(errorOf(response).code).toBe('VALIDATION_ERROR');
  });

  it('passes expected service errors through with their status and code', async () => {
    const { app } = buildApp({
      services: stubServices({
        getBooking: fail(new AppError(404, 'BOOKING_NOT_FOUND', 'Booking not found.')),
      }),
    });
    const response = await request(app).get(`/bookings/${BOOKING_ID}`).expect(404);
    expect(errorOf(response)).toEqual({ code: 'BOOKING_NOT_FOUND', message: 'Booking not found.' });
  });

  it('maps a database unique-constraint violation to 409 CONFLICT', async () => {
    const uniqueViolation = Object.assign(new Error('Unique constraint failed'), {
      name: 'PrismaClientKnownRequestError',
      code: 'P2002',
    });
    const { app } = buildApp({
      services: stubServices({ assign: fail(uniqueViolation) }),
    });
    const response = await request(app)
      .post(`/bookings/${BOOKING_ID}/assign`)
      .send({ ambulanceId: BOOKING_ID })
      .expect(409);
    expect(errorOf(response).code).toBe('CONFLICT');
  });

  it('maps a transient lock or serialization failure to a retryable 409 CONFLICT', async () => {
    const lockTimeout = Object.assign(new Error('canceling statement due to lock timeout'), {
      name: 'PrismaClientKnownRequestError',
      code: 'P2010',
      meta: { driverAdapterError: { cause: { originalCode: '55P03' } } },
    });
    const { app } = buildApp({ services: stubServices({ updateStatus: fail(lockTimeout) }) });
    const response = await request(app)
      .patch(`/bookings/${BOOKING_ID}/status`)
      .send({ status: 'CANCELLED' })
      .expect(409);
    expect(errorOf(response)).toMatchObject({ code: 'CONFLICT', details: { retryable: true } });
  });

  it('adds Retry-After to ASSIGNMENT_CONTENDED responses', async () => {
    const contended = new AppError(409, 'ASSIGNMENT_CONTENDED', 'Please retry.', {
      retryable: true,
    });
    const { app } = buildApp({ services: stubServices({ assign: fail(contended) }) });
    const response = await request(app).post(`/bookings/${BOOKING_ID}/assign`).expect(409);
    expect(response.headers['retry-after']).toBe('1');
    expect(errorOf(response).code).toBe('ASSIGNMENT_CONTENDED');
  });

  it('hides unexpected errors behind a generic 500 and logs them without patient data', async () => {
    const databaseError = Object.assign(
      new Error('Failing row contains (Unit Synthetic Patient, +91 90000 55555)'),
      {
        name: 'PrismaClientKnownRequestError',
        code: 'P2010',
        meta: {
          driverAdapterError: {
            cause: {
              originalCode: '23514',
              originalMessage:
                'new row violates check constraint "booking_ambulance_matches_status_check"',
              detail: 'Failing row contains (Unit Synthetic Patient, +91 90000 55555)',
            },
          },
        },
      },
    );
    const { app, logs } = buildApp({
      services: stubServices({ createBooking: fail(databaseError) }),
    });

    const response = await request(app).post('/bookings').send(validBooking).expect(500);

    expect(errorOf(response)).toEqual({
      code: 'INTERNAL_ERROR',
      message: 'An unexpected error occurred.',
    });
    const output = logs.join('\n');
    expect(output).toContain('booking_ambulance_matches_status_check');
    expect(output).toContain('23514');
    expect(output).not.toContain('Unit Synthetic Patient');
    expect(output).not.toContain('90000 55555');
    expect(JSON.stringify(response.body)).not.toContain('Failing row');
  });
});

describe('request validation', () => {
  it('rejects a non-UUID booking id before calling any service', async () => {
    const { app } = buildApp();
    const response = await request(app)
      .patch('/bookings/abc/status')
      .send({ status: 'EN_ROUTE' })
      .expect(400);
    expect(errorOf(response).details).toEqual({
      issues: [{ path: 'params.id', message: expect.any(String) as string }],
    });
  });

  it('rejects ASSIGNED through the status endpoint', async () => {
    const { app } = buildApp();
    const response = await request(app)
      .patch(`/bookings/${BOOKING_ID}/status`)
      .send({ status: 'ASSIGNED' })
      .expect(400);
    expect(JSON.stringify(errorOf(response).details)).toContain('body.status');
  });
});

describe('rate limiting', () => {
  it('returns 429 RATE_LIMITED once the general limit is used up', async () => {
    const { app } = buildApp({ config: { RATE_LIMIT_MAX: 2 } });
    await request(app).get('/nothing').expect(404);
    await request(app).get('/nothing').expect(404);
    const response = await request(app).get('/nothing').expect(429);
    expect(errorOf(response).code).toBe('RATE_LIMITED');
    expect(response.headers['ratelimit-policy']).toBeDefined();
  });

  it('applies the stricter write limit only to writes', async () => {
    const { app } = buildApp({ config: { RATE_LIMIT_WRITE_MAX: 1 } });
    await request(app).post('/bookings').send({}).expect(400);
    const response = await request(app).post('/bookings').send({}).expect(429);
    expect(errorOf(response).code).toBe('RATE_LIMITED');
    await request(app).get('/nothing').expect(404);
  });
});

describe('log privacy', () => {
  const NAME = 'Rahul Synthetic Verma';
  const PHONE = '+919812345678';
  const forbidden = [
    NAME,
    encodeURIComponent(NAME),
    'Rahul',
    'Verma',
    PHONE,
    '9812345678',
    encodeURIComponent(PHONE),
  ];

  function parseLines(logs: readonly string[]): Record<string, unknown>[] {
    return logs
      .flatMap((chunk) => chunk.split('\n').filter((line) => line.length > 0))
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  }

  it('never logs URLs, path parameters or query values, even when they contain patient details', async () => {
    const { app, logs } = buildApp({
      services: stubServices({ listAmbulances: fail(new Error('Simulated failure')) }),
    });

    await request(app)
      .get(`/bookings/${encodeURIComponent(NAME)}`)
      .expect(400);
    await request(app)
      .patch(`/bookings/${encodeURIComponent(PHONE)}/status`)
      .send({ status: 'EN_ROUTE' })
      .expect(400);
    await request(app)
      .post(`/bookings/${encodeURIComponent(PHONE)}/assign`)
      .send({ ambulanceId: BOOKING_ID })
      .expect(400);
    await request(app)
      .get(`/patients/${encodeURIComponent(NAME)}/${encodeURIComponent(PHONE)}`)
      .expect(404);
    await request(app)
      .get(`/bookings?patientName=${encodeURIComponent(NAME)}&phone=${encodeURIComponent(PHONE)}`)
      .expect(400);
    await request(app)
      .get(`/ambulances?name=${encodeURIComponent(NAME)}&phone=${encodeURIComponent(PHONE)}`)
      .expect(500);

    const output = logs.join('\n');
    for (const value of forbidden) {
      expect(output).not.toContain(value);
    }
    const entries = parseLines(logs);
    expect(entries.length).toBeGreaterThanOrEqual(7);
    for (const entry of entries) {
      expect(JSON.stringify(entry)).not.toMatch(/"(url|path|originalUrl|query|params)"/);
    }
  });

  it('logs only the request id, method, status and duration for each request', async () => {
    const { app, logs } = buildApp();
    await request(app)
      .get(`/bookings/${encodeURIComponent(NAME)}`)
      .expect(400);

    const [entry] = parseLines(logs);
    expect(entry?.['req']).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/) as string,
      method: 'GET',
    });
    expect(entry?.['res']).toEqual({ statusCode: 400 });
    expect(typeof entry?.['responseTime']).toBe('number');
  });

  it('logs failed requests by request id and method only', async () => {
    const { app, logs } = buildApp({
      services: stubServices({ listAmbulances: fail(new Error('Simulated failure')) }),
    });
    const response = await request(app)
      .get(`/ambulances?phone=${encodeURIComponent(PHONE)}`)
      .expect(500);

    const failure = parseLines(logs).find((entry) => entry['msg'] === 'Request failed');
    expect(failure).toMatchObject({
      requestId: response.headers['x-request-id'] as string,
      method: 'GET',
    });
    expect(Object.keys(failure ?? {}).sort()).toEqual([
      'err',
      'level',
      'method',
      'msg',
      'requestId',
      'time',
    ]);
  });

  it.each([
    ['GET', '/bookings/Rahul%20Synthetic%20Verma%E0%A4%A'],
    ['PATCH', '/bookings/Rahul%20Synthetic%20Verma%E0%A4%A/status'],
  ] as const)(
    'answers an undecodable path parameter (%s %s) with 400 and does not log its raw value',
    async (method, path) => {
      const { app, logs } = buildApp();
      const response = await (method === 'GET'
        ? request(app).get(path)
        : request(app).patch(path).send({}));

      expect(response.status).toBe(400);
      expect(errorOf(response)).toEqual({
        code: 'VALIDATION_ERROR',
        message: 'The request could not be read.',
      });
      const output = logs.join('\n');
      expect(output).not.toContain('Rahul');
      expect(output).not.toContain('Failed to decode');
    },
  );
});
