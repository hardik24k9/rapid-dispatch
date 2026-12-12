import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';

/** Either the root client or a client bound to an open transaction. */
export type DatabaseClient = PrismaClient | Prisma.TransactionClient;

export interface TransactionOptions {
  isolationLevel?: Prisma.TransactionIsolationLevel;
  /**
   * Longest time any statement in the transaction may wait for a row lock before failing
   * with lock_not_available (55P03). Keeps lock waits short and bounded.
   */
  lockTimeoutMs?: number;
}

/**
 * Runs work against repositories bound to one database transaction. Everything the
 * callback writes commits together or not at all.
 */
export interface UnitOfWork<R> {
  /** Repositories bound to the root client, for single-statement reads. */
  readonly repositories: R;
  run<T>(work: (repositories: R) => Promise<T>, options?: TransactionOptions): Promise<T>;
}

export function createPrismaUnitOfWork<R>(
  prisma: PrismaClient,
  createRepositories: (client: DatabaseClient) => R,
): UnitOfWork<R> {
  return {
    repositories: createRepositories(prisma),
    run: (work, options) =>
      prisma.$transaction(
        async (transaction) => {
          if (options?.lockTimeoutMs !== undefined) {
            // set_config(..., true) is SET LOCAL: it ends with this transaction.
            const timeout = `${String(Math.max(1, Math.round(options.lockTimeoutMs)))}ms`;
            await transaction.$queryRaw`SELECT set_config('lock_timeout', ${timeout}, true)`;
          }
          return work(createRepositories(transaction));
        },
        {
          isolationLevel: options?.isolationLevel ?? 'ReadCommitted',
          timeout: 10_000,
        },
      ),
  };
}
