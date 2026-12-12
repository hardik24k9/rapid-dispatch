import { Writable } from 'node:stream';

import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';

import { createApplication } from '../../../src/composition-root.js';
import { loadConfig } from '../../../src/config/env.js';
import { createTestApplication } from '../support/api-test-app.js';

const application = createTestApplication();

/** Points at a closed local port, so connecting fails at once. */
const UNREACHABLE_URL =
  'postgresql://rapid_dispatch:sentinel-secret@127.0.0.1:1/rapid_dispatch_test';

const unavailableLogs: string[] = [];
const unavailable = createApplication(
  loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'info', DATABASE_URL: UNREACHABLE_URL }),
  {
    readinessTimeoutMs: 1_000,
    logDestination: new Writable({
      write(chunk: Buffer, _encoding, callback) {
        unavailableLogs.push(chunk.toString());
        callback();
      },
    }),
  },
);

afterAll(async () => {
  await application.close();
  await unavailable.close();
});

describe('GET /health against PostgreSQL', () => {
  it('returns 200 when the test database is reachable', async () => {
    const response = await request(application.app).get('/health');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok' });
  });

  it('returns 503 when the database cannot be reached, without exposing any detail', async () => {
    const started = Date.now();
    const response = await request(unavailable.app).get('/health');
    expect(Date.now() - started).toBeLessThan(5_000);

    expect(response.status).toBe(503);
    expect(response.text).toBe('{"status":"unavailable"}');
    for (const secret of ['sentinel-secret', '127.0.0.1:1', 'postgresql://', 'ECONNREFUSED']) {
      expect(response.text).not.toContain(secret);
      expect(JSON.stringify(response.headers)).not.toContain(secret);
    }

    const logs = unavailableLogs.join('\n');
    expect(logs).toContain('Database readiness check failed');
    expect(logs).not.toContain('sentinel-secret');
    expect(logs).not.toContain('postgresql://');
  });

  it('keeps the business endpoints unchanged', async () => {
    const response = await request(application.app).get('/ambulances');
    expect(response.status).toBe(200);
    expect(response.body).toHaveProperty('data');
  });
});
