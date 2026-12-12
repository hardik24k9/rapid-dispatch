/** The PostgreSQL error the Prisma driver adapter attaches to a failed query, if any. */
export interface DriverErrorCause {
  originalCode?: unknown;
  originalMessage?: unknown;
  constraint?: unknown;
}

export function driverErrorCause(meta: unknown): DriverErrorCause | undefined {
  if (typeof meta !== 'object' || meta === null) {
    return undefined;
  }
  const cause = (meta as { driverAdapterError?: { cause?: unknown } }).driverAdapterError?.cause;
  return typeof cause === 'object' && cause !== null ? cause : undefined;
}

/** The PostgreSQL SQLSTATE of a failed Prisma query, for example "55P03". */
export function sqlStateOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) {
    return undefined;
  }
  const code = driverErrorCause((error as { meta?: unknown }).meta)?.originalCode;
  return typeof code === 'string' ? code : undefined;
}

/**
 * Failures caused only by other transactions holding locks, which succeed when retried:
 * lock_not_available (lock_timeout elapsed), serialization_failure and deadlock_detected.
 */
const TRANSIENT_CONCURRENCY_SQL_STATES: ReadonlySet<string> = new Set(['55P03', '40001', '40P01']);

export function isTransientConcurrencyError(error: unknown): boolean {
  const sqlState = sqlStateOf(error);
  return sqlState !== undefined && TRANSIENT_CONCURRENCY_SQL_STATES.has(sqlState);
}
