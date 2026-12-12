import pg from 'pg';

/** The only database the integration tests may connect to. They truncate its tables. */
export const TEST_DATABASE_NAME = 'rapid_dispatch_test';

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);
const ALLOWED_PROTOCOLS: ReadonlySet<string> = new Set(['postgresql:', 'postgres:']);

/**
 * Throws unless `raw` points at the project test database on a loopback host.
 *
 * Accepted: database `rapid_dispatch_test` on localhost, 127.0.0.1 or ::1, with no query
 * parameters. Query parameters are rejected because the PostgreSQL driver lets parameters
 * such as `host` or `dbname` override the host and database written in the URL.
 *
 * Error messages never include the URL, so credentials cannot leak into test output.
 */
export function assertSafeTestDatabaseUrl(raw: string): void {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('TEST_DATABASE_URL is not a valid connection URL.');
  }

  if (!ALLOWED_PROTOCOLS.has(url.protocol)) {
    throw new Error('TEST_DATABASE_URL must be a postgresql:// connection URL.');
  }
  if (url.search !== '' || url.hash !== '') {
    throw new Error('TEST_DATABASE_URL must not contain query parameters or a fragment.');
  }
  if (!LOOPBACK_HOSTS.has(url.hostname)) {
    throw new Error('Database integration tests only run against a loopback PostgreSQL host.');
  }

  let databaseName: string;
  try {
    databaseName = decodeURIComponent(url.pathname.replace(/^\//, ''));
  } catch {
    throw new Error('TEST_DATABASE_URL has an invalid database name.');
  }
  if (databaseName !== TEST_DATABASE_NAME) {
    throw new Error(
      `Database integration tests only run against the "${TEST_DATABASE_NAME}" database.`,
    );
  }
}

/** Returns TEST_DATABASE_URL after checking it with assertSafeTestDatabaseUrl. */
export function getTestDatabaseUrl(): string {
  const raw = process.env['TEST_DATABASE_URL'];
  if (raw === undefined || raw.length === 0) {
    throw new Error('TEST_DATABASE_URL must be set to run the database integration tests.');
  }
  assertSafeTestDatabaseUrl(raw);
  return raw;
}

export function createTestPool(): pg.Pool {
  return new pg.Pool({ connectionString: getTestDatabaseUrl(), max: 4 });
}

/** Empties every application table. Only ever called with a pool from createTestPool(). */
export async function truncateAllTables(pool: pg.Pool): Promise<void> {
  await pool.query('TRUNCATE TABLE booking_status_history, booking, ambulance');
}

/** Arbitrary but fixed key for the advisory lock that serialises integration test files. */
export const INTEGRATION_TEST_LOCK_KEY = 'rapid-dispatch:integration-tests';

/**
 * Holds a session-level PostgreSQL advisory lock on the test database until the returned
 * function is called. Every integration test file takes it for its whole run, so files never
 * overlap, even when two test runs are started in separate processes at the same time.
 */
export async function acquireIntegrationTestLock(): Promise<() => Promise<void>> {
  const client = new pg.Client({ connectionString: getTestDatabaseUrl() });
  await client.connect();
  try {
    await client.query('SELECT pg_advisory_lock(hashtext($1))', [INTEGRATION_TEST_LOCK_KEY]);
  } catch (error) {
    await client.end();
    throw error;
  }
  return async () => {
    try {
      await client.query('SELECT pg_advisory_unlock(hashtext($1))', [INTEGRATION_TEST_LOCK_KEY]);
    } finally {
      await client.end();
    }
  };
}
