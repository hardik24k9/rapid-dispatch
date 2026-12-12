import type { Clock } from '../../shared/clock.js';
import type { Logger } from '../../shared/logging/logger.js';
import { InMemoryQueueProvider, type InMemoryQueueOptions } from './in-memory-queue-provider.js';
import type { QueueProvider } from './queue-provider.js';

export const QUEUE_PROVIDER_KINDS = ['in-memory', 'sqs'] as const;
export type QueueProviderKind = (typeof QUEUE_PROVIDER_KINDS)[number];

export class QueueProviderNotImplementedError extends Error {
  constructor(kind: QueueProviderKind) {
    super(`Queue provider "${kind}" is not implemented. Set QUEUE_PROVIDER=in-memory.`);
    this.name = 'QueueProviderNotImplementedError';
  }
}

export interface QueueProviderDependencies {
  clock: Clock;
  logger: Logger;
  inMemory?: Partial<InMemoryQueueOptions>;
}

/** Chooses the queue implementation from configuration. Unimplemented providers fail at startup. */
export function createQueueProvider(
  kind: QueueProviderKind,
  dependencies: QueueProviderDependencies,
): QueueProvider {
  switch (kind) {
    case 'in-memory':
      return new InMemoryQueueProvider(
        dependencies.clock,
        dependencies.logger,
        dependencies.inMemory,
      );
    case 'sqs':
      throw new QueueProviderNotImplementedError(kind);
  }
}
