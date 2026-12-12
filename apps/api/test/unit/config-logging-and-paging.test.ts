import { describe, expect, it } from 'vitest';

import { isLoopbackHost, loadConfig } from '../../src/config/env.js';
import {
  DEFAULT_LIST_STATUSES,
  buildPaginationMeta,
} from '../../src/modules/bookings/application/booking-service.js';
import { serializeError } from '../../src/shared/logging/logger.js';

const DATABASE_URL = 'postgresql://user:super-secret-password@localhost:5432/rapid_dispatch';

describe('loadConfig', () => {
  it('applies safe defaults', () => {
    const config = loadConfig({ DATABASE_URL });
    expect(config).toMatchObject({
      NODE_ENV: 'development',
      LOG_LEVEL: 'info',
      API_HOST: '127.0.0.1',
      API_PORT: 3000,
      CORS_ORIGIN: ['http://localhost:4173', 'http://localhost:5173'],
      RATE_LIMIT_MAX: 300,
      RATE_LIMIT_WRITE_MAX: 60,
    });
  });

  it('parses a comma-separated CORS allowlist', () => {
    const config = loadConfig({
      DATABASE_URL,
      CORS_ORIGIN: 'http://localhost:4173, http://127.0.0.1:4173',
    });
    expect(config.CORS_ORIGIN).toEqual(['http://localhost:4173', 'http://127.0.0.1:4173']);
  });

  it('names invalid variables without revealing their values', () => {
    let message = '';
    try {
      loadConfig({
        DATABASE_URL: 'mysql://user:super-secret-password@localhost/db',
        API_PORT: 'eighty',
      });
    } catch (error) {
      message = error instanceof Error ? error.message : '';
    }
    expect(message).toContain('DATABASE_URL');
    expect(message).toContain('API_PORT');
    expect(message).not.toContain('super-secret-password');
  });

  it('requires DATABASE_URL', () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/);
  });
});

describe('serializeError', () => {
  it('keeps only codes and the constraint name for database errors', () => {
    const error = Object.assign(
      new Error('Failing row contains (Synthetic Name, +91 98765 43210)'),
      {
        name: 'PrismaClientKnownRequestError',
        code: 'P2002',
        meta: {
          driverAdapterError: {
            cause: {
              originalCode: '23505',
              originalMessage:
                'duplicate key value violates unique constraint "booking_one_active_booking_per_ambulance_key"',
              constraint: { index: 'booking_one_active_booking_per_ambulance_key' },
              detail: 'Key (ambulance_id)=(...) already exists. Synthetic Name',
            },
          },
        },
      },
    );

    const logged = serializeError(error);

    expect(logged).toEqual({
      type: 'PrismaClientKnownRequestError',
      code: 'P2002',
      sqlState: '23505',
      constraint: 'booking_one_active_booking_per_ambulance_key',
    });
    expect(JSON.stringify(logged)).not.toContain('Synthetic Name');
  });

  it('keeps the message and stack of ordinary errors', () => {
    const logged = serializeError(new Error('Something broke'));
    expect(logged.type).toBe('Error');
    expect(logged.message).toBe('Something broke');
    expect(logged.stack).toContain('Something broke');
  });

  it('handles values that are not errors', () => {
    expect(serializeError('oops')).toEqual({ type: 'string' });
  });
});

describe('booking list helpers', () => {
  it('lists every non-terminal status by default', () => {
    expect(DEFAULT_LIST_STATUSES).toEqual([
      'REQUESTED',
      'ASSIGNED',
      'EN_ROUTE',
      'AT_PICKUP',
      'TO_HOSPITAL',
    ]);
  });

  it.each([
    [1, 20, 0, 0],
    [1, 20, 1, 1],
    [2, 20, 40, 2],
    [3, 20, 41, 3],
    [9, 10, 5, 1],
  ])('page %i, limit %i, total %i -> %i pages', (page, limit, total, totalPages) => {
    expect(buildPaginationMeta(page, limit, total)).toEqual({ page, limit, total, totalPages });
  });
});

describe('API_HOST', () => {
  it.each(['127.0.0.1', 'localhost', '::1', '127.0.0.2', '127.255.255.254'])(
    'accepts the loopback address %s',
    (host) => {
      expect(loadConfig({ DATABASE_URL, API_HOST: host }).API_HOST).toBe(host);
      expect(isLoopbackHost(host)).toBe(true);
    },
  );

  it.each([
    ['the IPv4 wildcard', '0.0.0.0'],
    ['the IPv6 wildcard', '::'],
    ['a bracketed IPv6 wildcard', '[::]'],
    ['a bracketed loopback', '[::1]'],
    ['an asterisk', '*'],
    ['a 192.168 LAN address', '192.168.1.20'],
    ['a 10.x LAN address', '10.0.0.5'],
    ['a 172.16 LAN address', '172.16.4.2'],
    ['a public IPv4 address', '8.8.8.8'],
    ['a link-local IPv6 address', 'fe80::1'],
    ['an IPv4-mapped IPv6 address', '::ffff:127.0.0.1'],
    ['an arbitrary hostname', 'api.example.com'],
    ['a look-alike hostname', 'localhost.example.com'],
    ['a hostname starting with 127', '127.0.0.1.example.com'],
    ['an invalid IPv4 address', '127.0.0.256'],
    ['an empty string', ''],
  ])('rejects %s (%s)', (_label, host) => {
    expect(isLoopbackHost(host)).toBe(false);
    expect(() => loadConfig({ DATABASE_URL, API_HOST: host })).toThrow(/API_HOST/);
  });

  it('defaults to 127.0.0.1', () => {
    expect(loadConfig({ DATABASE_URL }).API_HOST).toBe('127.0.0.1');
  });
});
