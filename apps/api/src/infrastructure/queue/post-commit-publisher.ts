import type { DomainEvent } from '@rapid-dispatch/contracts';

import type { Logger } from '../../shared/logging/logger.js';
import type { EventPublisher } from './queue-provider.js';

/**
 * Publishes events for changes that have already been committed. It never throws: a
 * publishing failure is logged by event id and type, and the committed booking change and its
 * HTTP response are unaffected.
 *
 * Durability limitation: if the process stops after the commit and before or during publishing,
 * the event is lost. A transactional outbox would close this gap and is a future improvement.
 */
export interface PostCommitPublisher {
  publishCommitted(event: DomainEvent): Promise<void>;
}

export function createPostCommitPublisher(
  publisher: EventPublisher,
  logger: Logger,
): PostCommitPublisher {
  return {
    publishCommitted: async (event) => {
      try {
        await publisher.publish(event);
      } catch (error) {
        logger.error(
          { eventId: event.eventId, eventType: event.type, err: error },
          'Event could not be published after commit; the committed change stands',
        );
      }
    },
  };
}
