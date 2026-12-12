import { DOMAIN_EVENT_TYPES, domainEventSchema, type DomainEvent } from '@rapid-dispatch/contracts';

import {
  InvalidEventError,
  type EventSubscriber,
} from '../../infrastructure/queue/queue-provider.js';
import type { Logger } from '../../shared/logging/logger.js';
import type { NotificationProvider, NotificationRecord } from './notification-provider.js';

/** Event ids remembered for duplicate detection. Oldest are forgotten first. */
const REMEMBERED_EVENT_IDS = 10_000;

/** Maps an event to the notification it produces. No business rules are applied here. */
export function toNotification(event: DomainEvent): NotificationRecord {
  return {
    eventId: event.eventId,
    eventType: event.type,
    bookingId: event.bookingId,
    ambulanceId: event.ambulanceId,
    priority: event.priority,
    occurredAt: event.occurredAt,
  };
}

/**
 * Turns booking events into notifications. Depends only on the subscriber interface, so it
 * works unchanged with any queue provider.
 *
 * Idempotent within this process: an event id that has already produced a notification is
 * skipped, and a second delivery that arrives while the first send is still in progress waits
 * for that send instead of starting another. A failed send is not remembered, so a later
 * delivery of the same event is attempted again.
 *
 * Limitation: this memory is per process, bounded and lost on restart. Idempotency across
 * processes or restarts (for example, at-least-once delivery from a queue such as SQS) needs
 * durable storage keyed by event id, which a future provider implementation must add.
 */
export class NotificationConsumer {
  private readonly delivered = new Set<string>();
  private readonly deliveredOrder: string[] = [];
  /** Sends in progress, by event id. An entry is removed when its send settles. */
  private readonly inFlight = new Map<string, Promise<void>>();

  constructor(
    private readonly provider: NotificationProvider,
    private readonly logger: Logger,
  ) {}

  register(subscriber: EventSubscriber): void {
    for (const type of DOMAIN_EVENT_TYPES) {
      subscriber.subscribe(type, (event) => this.handle(event));
    }
  }

  async handle(event: DomainEvent): Promise<void> {
    // Validate again: a future provider may deliver JSON from outside this process.
    const parsed = domainEventSchema.safeParse(event);
    if (!parsed.success) {
      throw new InvalidEventError();
    }
    const valid = parsed.data;
    if (this.delivered.has(valid.eventId)) {
      this.logger.info(
        { eventId: valid.eventId, eventType: valid.type },
        'Notification already sent; skipping duplicate',
      );
      return;
    }
    const pending = this.inFlight.get(valid.eventId);
    if (pending !== undefined) {
      this.logger.info(
        { eventId: valid.eventId, eventType: valid.type },
        'Notification already being sent; waiting for it instead of sending again',
      );
      // Shares the outcome: if that send fails, this delivery fails too and nothing is remembered.
      return pending;
    }

    // Registered before send() is called, so even a provider that throws synchronously is covered
    // and a concurrent duplicate always finds this entry.
    const sending = Promise.resolve()
      .then(() => this.provider.send(toNotification(valid)))
      .then(() => {
        this.remember(valid.eventId);
      });
    this.inFlight.set(valid.eventId, sending);
    try {
      await sending;
    } finally {
      this.inFlight.delete(valid.eventId);
    }
  }

  private remember(eventId: string): void {
    this.delivered.add(eventId);
    this.deliveredOrder.push(eventId);
    while (this.deliveredOrder.length > REMEMBERED_EVENT_IDS) {
      const oldest = this.deliveredOrder.shift();
      if (oldest !== undefined) {
        this.delivered.delete(oldest);
      }
    }
  }
}
