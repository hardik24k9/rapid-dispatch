import type { Logger } from '../shared/logging/logger.js';

/** Whether the API can serve requests: today, whether PostgreSQL answers. */
export interface ReadinessCheck {
  isReady(): Promise<boolean>;
}

/** The minimal database access the check needs. */
export interface DatabasePing {
  ping(): Promise<unknown>;
}

export const DEFAULT_READINESS_TIMEOUT_MS = 2_000;

/**
 * Pings the database with a bounded wait. Any failure or timeout means "not ready".
 * Only the error type and code are logged: connection errors can name internal hosts and
 * addresses, and the connection string is never logged.
 */
export function createDatabaseReadinessCheck(
  database: DatabasePing,
  logger: Logger,
  timeoutMs: number = DEFAULT_READINESS_TIMEOUT_MS,
): ReadinessCheck {
  return {
    isReady: async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const timeout = new Promise<PingOutcome>((resolve) => {
          timer = setTimeout(() => {
            resolve({ kind: 'timeout' });
          }, timeoutMs);
        });
        // The executor turns a synchronous throw from ping() into a rejection, so it is handled
        // exactly like a failed query.
        const ping = new Promise<unknown>((resolve) => {
          resolve(database.ping());
        }).then(
          (): PingOutcome => ({ kind: 'ok' }),
          (error: unknown): PingOutcome => ({ kind: 'error', error }),
        );
        const outcome = await Promise.race([ping, timeout]);
        if (outcome.kind === 'ok') {
          return true;
        }
        logger.warn(
          outcome.kind === 'timeout'
            ? { reason: 'timeout', timeoutMs }
            : { reason: 'error', ...describeError(outcome.error) },
          'Database readiness check failed',
        );
        return false;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

type PingOutcome = { kind: 'ok' } | { kind: 'timeout' } | { kind: 'error'; error: unknown };

function describeError(error: unknown): { errorType: string; errorCode?: string } {
  if (!(error instanceof Error)) {
    return { errorType: typeof error };
  }
  const code = (error as Error & { code?: unknown }).code;
  return typeof code === 'string'
    ? { errorType: error.name, errorCode: code }
    : { errorType: error.name };
}
