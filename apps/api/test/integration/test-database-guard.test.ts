import { describe, expect, it } from 'vitest';

import { assertSafeTestDatabaseUrl } from './support/test-database.js';

// Synthetic credentials used only to prove they never appear in error messages.
const SECRET_PASSWORD = 'guard-test-secret-value';

function urlFor(host: string, database: string, suffix = ''): string {
  return `postgresql://rapid_dispatch:${SECRET_PASSWORD}@${host}:5432/${database}${suffix}`;
}

function rejectionMessage(raw: string): string {
  try {
    assertSafeTestDatabaseUrl(raw);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error('Expected the URL to be rejected.');
}

describe('test database guard', () => {
  it.each([
    ['localhost', 'localhost'],
    ['127.0.0.1', '127.0.0.1'],
    ['IPv6 loopback', '[::1]'],
  ])('accepts rapid_dispatch_test on %s', (_label, host) => {
    expect(() => {
      assertSafeTestDatabaseUrl(urlFor(host, 'rapid_dispatch_test'));
    }).not.toThrow();
  });

  it('accepts the postgres:// scheme as well', () => {
    expect(() => {
      assertSafeTestDatabaseUrl(
        urlFor('localhost', 'rapid_dispatch_test').replace('postgresql:', 'postgres:'),
      );
    }).not.toThrow();
  });

  it.each([
    'other_project_test',
    'rapid_dispatch_test_test',
    'RAPID_DISPATCH_TEST',
    'x_rapid_dispatch_test',
  ])('rejects another local database ending in _test (%s)', (database) => {
    expect(rejectionMessage(urlFor('localhost', database))).toMatch(
      /"rapid_dispatch_test" database/,
    );
  });

  it.each(['rapid_dispatch', 'postgres', 'template1', ''])(
    'rejects a non-test database (%s)',
    (database) => {
      expect(rejectionMessage(urlFor('127.0.0.1', database))).toMatch(
        /"rapid_dispatch_test" database/,
      );
    },
  );

  it.each(['db.example.com', '10.0.0.5', '192.168.1.20', 'localhost.example.com', '[2001:db8::1]'])(
    'rejects a remote database host (%s)',
    (host) => {
      expect(rejectionMessage(urlFor(host, 'rapid_dispatch_test'))).toMatch(
        /loopback PostgreSQL host/,
      );
    },
  );

  it.each([
    ['host override', '?host=db.example.com'],
    ['database override', '?dbname=rapid_dispatch'],
    ['options', '?options=-c%20search_path%3Dother'],
    ['fragment', '#rapid_dispatch'],
  ])('rejects a URL with a %s', (_label, suffix) => {
    expect(rejectionMessage(urlFor('localhost', 'rapid_dispatch_test', suffix))).toMatch(
      /query parameters or a fragment/,
    );
  });

  it.each(['mysql://localhost/rapid_dispatch_test', 'not a url', 'file:///rapid_dispatch_test'])(
    'rejects a value that is not a PostgreSQL URL (%s)',
    (raw) => {
      expect(() => {
        assertSafeTestDatabaseUrl(raw);
      }).toThrow();
    },
  );

  it('never includes the URL or password in error messages', () => {
    const rejected = [
      urlFor('db.example.com', 'rapid_dispatch_test'),
      urlFor('localhost', 'other_project_test'),
      urlFor('localhost', 'rapid_dispatch_test', '?host=db.example.com'),
    ];
    for (const raw of rejected) {
      const message = rejectionMessage(raw);
      expect(message).not.toContain(SECRET_PASSWORD);
      expect(message).not.toContain('db.example.com');
      expect(message).not.toContain('other_project_test');
    }
  });
});
