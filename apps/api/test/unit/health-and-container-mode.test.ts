import { Writable } from 'node:stream';

import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createApp, type AppServices } from '../../src/app.js';
import {
  CONTAINER_BIND_HOST,
  detectRuntimeEnvironment,
  loadConfig,
  type RuntimeEnvironment,
} from '../../src/config/env.js';
import { createDatabaseReadinessCheck, type ReadinessCheck } from '../../src/health/readiness.js';
import { createLogger } from '../../src/shared/logging/logger.js';

const DATABASE_URL = 'postgresql://user:sentinel-secret@db.internal:5432/rapid_dispatch';
const IN_CONTAINER: RuntimeEnvironment = { isContainer: true };
const ON_HOST: RuntimeEnvironment = { isContainer: false };

function capture(): { logs: string[]; destination: Writable } {
  const logs: string[] = [];
  const destination = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      logs.push(chunk.toString());
      callback();
    },
  });
  return { logs, destination };
}

function buildApp(readiness: ReadinessCheck, rateLimitMax = 1_000) {
  const { logs, destination } = capture();
  const services = {
    bookings: {},
    dispatch: {},
    ambulances: { listAmbulances: () => Promise.resolve([]) },
  } as unknown as AppServices;
  const app = createApp({
    config: {
      CORS_ORIGIN: ['http://localhost:4173'],
      RATE_LIMIT_WINDOW_MS: 60_000,
      RATE_LIMIT_MAX: rateLimitMax,
      RATE_LIMIT_WRITE_MAX: rateLimitMax,
    },
    logger: createLogger('info', destination),
    services,
    readiness,
  });
  return { app, logs };
}

const ready: ReadinessCheck = { isReady: () => Promise.resolve(true) };
const notReady: ReadinessCheck = { isReady: () => Promise.resolve(false) };

afterEach(() => {
  vi.useRealTimers();
});

describe('GET /health', () => {
  it('returns 200 with a minimal body when the database is reachable', async () => {
    const response = await request(buildApp(ready).app).get('/health');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok' });
    expect(response.headers['content-type']).toMatch(/^application\/json/);
    expect(response.headers['cache-control']).toBe('no-store');
    // The API's JSON-only security headers still apply.
    expect(response.headers['content-security-policy']).toContain("default-src 'none'");
    expect(response.headers['x-content-type-options']).toBe('nosniff');
  });

  it('returns 503 with the same minimal shape, and no details, when the database is unavailable', async () => {
    const response = await request(buildApp(notReady).app).get('/health');
    expect(response.status).toBe(503);
    expect(response.body).toEqual({ status: 'unavailable' });
    expect(response.text).toBe('{"status":"unavailable"}');
  });

  it('is not rate limited and does not use up the request allowance', async () => {
    const { app } = buildApp(ready, 2);
    for (let index = 0; index < 10; index += 1) {
      expect((await request(app).get('/health')).status).toBe(200);
    }
    expect((await request(app).get('/ambulances')).status).toBe(200);
    expect((await request(app).get('/ambulances')).status).toBe(200);
    expect((await request(app).get('/ambulances')).status).toBe(429);
    expect((await request(app).get('/health')).status).toBe(200);
  });

  it('does not write a request log line for each probe', async () => {
    const { app, logs } = buildApp(ready);
    await request(app).get('/health');
    expect(logs).toEqual([]);
    await request(app).get('/ambulances');
    expect(logs).toHaveLength(1);
  });

  it('only answers GET', async () => {
    const response = await request(buildApp(ready).app).post('/health').send({});
    expect(response.status).toBe(404);
  });
});

describe('database readiness check', () => {
  it('is ready when the ping succeeds, and leaves no timer behind', async () => {
    vi.useFakeTimers();
    const { logs, destination } = capture();
    const check = createDatabaseReadinessCheck(
      { ping: () => Promise.resolve([{ '?column?': 1 }]) },
      createLogger('info', destination),
    );
    await expect(check.isReady()).resolves.toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(logs).toEqual([]);
  });

  it('is not ready when the ping fails, and logs only the error type and code', async () => {
    const { logs, destination } = capture();
    const failure = Object.assign(
      new Error(`connect ECONNREFUSED 172.18.0.2:5432 (${DATABASE_URL})`),
      { code: 'ECONNREFUSED' },
    );
    const check = createDatabaseReadinessCheck(
      { ping: () => Promise.reject(failure) },
      createLogger('info', destination),
    );

    await expect(check.isReady()).resolves.toBe(false);
    const output = logs.join('\n');
    expect(output).toContain('Database readiness check failed');
    expect(output).toContain('"errorType":"Error"');
    expect(output).toContain('"errorCode":"ECONNREFUSED"');
    expect(output).not.toContain('172.18.0.2');
    expect(output).not.toContain('sentinel-secret');
    expect(output).not.toContain('db.internal');
  });

  it('treats a synchronous throw from the ping like a failed query', async () => {
    vi.useFakeTimers();
    const { logs, destination } = capture();
    const check = createDatabaseReadinessCheck(
      {
        ping: () => {
          throw Object.assign(new Error(`pool exhausted for ${DATABASE_URL} at 172.18.0.2`), {
            code: 'EPOOL',
          });
        },
      },
      createLogger('info', destination),
    );

    await expect(check.isReady()).resolves.toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    const output = logs.join('\n');
    expect(output).toContain('"reason":"error"');
    expect(output).toContain('"errorType":"Error"');
    expect(output).toContain('"errorCode":"EPOOL"');
    expect(output).not.toContain('sentinel-secret');
    expect(output).not.toContain('172.18.0.2');
    expect(output).not.toContain('pool exhausted');
  });

  it('answers 503, not 500, when the ping throws synchronously', async () => {
    const { destination } = capture();
    const readiness = createDatabaseReadinessCheck(
      {
        ping: () => {
          throw new Error('synchronous failure');
        },
      },
      createLogger('info', destination),
    );
    const response = await request(buildApp(readiness).app).get('/health');
    expect(response.status).toBe(503);
    expect(response.body).toEqual({ status: 'unavailable' });
  });

  it('does not mistake a rejection value of "ok" for success', async () => {
    const { destination } = capture();
    const check = createDatabaseReadinessCheck(
      { ping: () => Promise.reject(new Error('ok')) },
      createLogger('info', destination),
    );
    await expect(check.isReady()).resolves.toBe(false);
    const stringRejection = createDatabaseReadinessCheck(
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- deliberate
      { ping: () => Promise.reject('ok') },
      createLogger('info', destination),
    );
    await expect(stringRejection.isReady()).resolves.toBe(false);
  });

  it('is not ready when the database does not answer in time, without waiting longer', async () => {
    vi.useFakeTimers();
    const { logs, destination } = capture();
    let rejectLate: (error: Error) => void = () => undefined;
    const check = createDatabaseReadinessCheck(
      {
        ping: () =>
          new Promise((_resolve, reject) => {
            rejectLate = reject;
          }),
      },
      createLogger('info', destination),
      1_500,
    );

    const result = check.isReady();
    await vi.advanceTimersByTimeAsync(1_500);
    await expect(result).resolves.toBe(false);
    expect(logs.join('\n')).toContain('"reason":"timeout"');

    // A ping that fails after the timeout is ignored, not an unhandled rejection.
    rejectLate(new Error('late failure'));
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('API_PORT', () => {
  it('uses PORT when API_PORT is not supplied', () => {
    expect(loadConfig({ DATABASE_URL, PORT: '10000' }, ON_HOST).API_PORT).toBe(10000);
  });

  it('prefers explicit API_PORT over PORT', () => {
    expect(loadConfig({ DATABASE_URL, API_PORT: '3000', PORT: '10000' }, ON_HOST).API_PORT).toBe(
      3000,
    );
  });

  it('defaults to 3000 when neither port is supplied', () => {
    expect(loadConfig({ DATABASE_URL }, ON_HOST).API_PORT).toBe(3000);
  });
});
describe('API_HOST outside container mode (host development)', () => {
  it.each(['127.0.0.1', 'localhost', '::1'])('still accepts the loopback address %s', (host) => {
    const config = loadConfig({ DATABASE_URL, API_HOST: host }, ON_HOST);
    expect(config.API_HOST).toBe(host);
    expect(config.API_CONTAINER_MODE).toBe(false);
  });

  it.each(['0.0.0.0', '::', '192.168.1.20', '10.0.0.5', 'api', 'api.example.com'])(
    'rejects %s, even when actually running inside a container',
    (host) => {
      for (const runtime of [ON_HOST, IN_CONTAINER]) {
        expect(() => loadConfig({ DATABASE_URL, API_HOST: host }, runtime)).toThrow(
          'Invalid configuration for: API_HOST',
        );
        expect(() =>
          loadConfig({ DATABASE_URL, API_HOST: host, API_CONTAINER_MODE: 'false' }, runtime),
        ).toThrow('Invalid configuration for: API_HOST');
      }
    },
  );

  it('defaults to loopback with container mode off', () => {
    const config = loadConfig({ DATABASE_URL }, IN_CONTAINER);
    expect(config.API_HOST).toBe('127.0.0.1');
    expect(config.API_CONTAINER_MODE).toBe(false);
  });
});

describe('API_HOST in container mode', () => {
  const containerEnv = { DATABASE_URL, API_CONTAINER_MODE: 'true' };

  it('allows binding to all interfaces of the container', () => {
    expect(CONTAINER_BIND_HOST).toBe('0.0.0.0');
    const config = loadConfig({ ...containerEnv, API_HOST: '0.0.0.0' }, IN_CONTAINER);
    expect(config.API_HOST).toBe('0.0.0.0');
    expect(config.API_CONTAINER_MODE).toBe(true);
  });

  it('still allows loopback addresses', () => {
    expect(loadConfig({ ...containerEnv, API_HOST: '127.0.0.1' }, IN_CONTAINER).API_HOST).toBe(
      '127.0.0.1',
    );
  });

  it.each([
    ['the IPv6 wildcard', '::'],
    ['a bracketed IPv6 wildcard', '[::]'],
    ['an asterisk', '*'],
    ['a LAN address', '192.168.1.20'],
    ['a container-network address', '172.18.0.5'],
    ['a public address', '8.8.8.8'],
    ['a service name', 'api'],
    ['an external hostname', 'api.example.com'],
    ['0.0.0.0 with whitespace', ' 0.0.0.0'],
    ['a different spelling of the wildcard', '0'],
  ])('still rejects %s (%s)', (_label, host) => {
    expect(() => loadConfig({ ...containerEnv, API_HOST: host }, IN_CONTAINER)).toThrow(
      'Invalid configuration for: API_HOST',
    );
  });

  it('is refused outside a container, whatever the host', () => {
    for (const host of ['0.0.0.0', '127.0.0.1']) {
      expect(() => loadConfig({ ...containerEnv, API_HOST: host }, ON_HOST)).toThrow(
        'Invalid configuration for: API_CONTAINER_MODE',
      );
    }
  });

  it.each(['TRUE', 'True', '1', 'yes', 'on', ''])(
    'accepts only the exact value "true", not %j',
    (value) => {
      expect(() =>
        loadConfig({ DATABASE_URL, API_CONTAINER_MODE: value, API_HOST: '0.0.0.0' }, IN_CONTAINER),
      ).toThrow(/API_CONTAINER_MODE/);
    },
  );

  it('never puts configuration values in the error', () => {
    try {
      loadConfig({ ...containerEnv, API_HOST: '192.168.1.20' }, IN_CONTAINER);
      expect.unreachable();
    } catch (error) {
      expect(String(error)).not.toContain('192.168.1.20');
      expect(String(error)).not.toContain('sentinel-secret');
    }
  });
});

describe('container detection', () => {
  it('recognises Docker and Podman containers by their marker files', () => {
    expect(detectRuntimeEnvironment((path) => path === '/.dockerenv', {})).toEqual(IN_CONTAINER);
    expect(detectRuntimeEnvironment((path) => path === '/run/.containerenv', {})).toEqual(
      IN_CONTAINER,
    );
    expect(detectRuntimeEnvironment(() => false, {})).toEqual(ON_HOST);
  });

  it('recognises Render runtime by RENDER=true without container marker files', () => {
    expect(detectRuntimeEnvironment(() => false, { RENDER: 'true' })).toEqual(IN_CONTAINER);
  });

  it.each(['TRUE', 'True', '1', 'yes', 'on', 'false', ' true', 'true ', ''])(
    'does not treat RENDER=%j as a supported runtime',
    (value) => {
      expect(detectRuntimeEnvironment(() => false, { RENDER: value })).toEqual(ON_HOST);
    },
  );

  it('accepts API_HOST=0.0.0.0 on Render when API_CONTAINER_MODE=true', () => {
    const config = loadConfig(
      {
        DATABASE_URL,
        RENDER: 'true',
        API_CONTAINER_MODE: 'true',
        API_HOST: '0.0.0.0',
      },
      detectRuntimeEnvironment(() => false, { RENDER: 'true' }),
    );
    expect(config.API_HOST).toBe('0.0.0.0');
    expect(config.API_CONTAINER_MODE).toBe(true);
  });

  it('still rejects wildcard binding on Render without explicit container mode', () => {
    const renderRuntime = detectRuntimeEnvironment(() => false, { RENDER: 'true' });
    expect(() =>
      loadConfig({ DATABASE_URL, RENDER: 'true', API_HOST: '0.0.0.0' }, renderRuntime),
    ).toThrow('Invalid configuration for: API_HOST');
    expect(() =>
      loadConfig(
        { DATABASE_URL, RENDER: 'true', API_CONTAINER_MODE: 'false', API_HOST: '0.0.0.0' },
        renderRuntime,
      ),
    ).toThrow('Invalid configuration for: API_HOST');
  });
});
