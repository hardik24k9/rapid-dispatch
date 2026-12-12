import type { DomainEvent, DomainEventType } from '@rapid-dispatch/contracts';

import type { Logger } from '../../shared/logging/logger.js';

/** What a notification says, using identifiers only. Never patient details or locations. */
export interface NotificationRecord {
  /** The event that caused the notification; also its idempotency key. */
  eventId: string;
  eventType: DomainEventType;
  bookingId: string;
  ambulanceId: string;
  priority: DomainEvent['priority'];
  occurredAt: string;
}

/** Sends notifications. Real SMS or email providers are out of scope for this project. */
export interface NotificationProvider {
  send(notification: NotificationRecord): Promise<void>;
}

/**
 * Local development provider: sends nothing externally. It logs each notification by id and
 * keeps the records in memory, in delivery order, so behaviour is deterministic and testable.
 */
export class DevelopmentNotificationProvider implements NotificationProvider {
  private readonly records: NotificationRecord[] = [];

  constructor(private readonly logger: Logger) {}

  get sent(): readonly NotificationRecord[] {
    return this.records;
  }

  send(notification: NotificationRecord): Promise<void> {
    this.records.push({ ...notification });
    this.logger.info(
      {
        eventId: notification.eventId,
        eventType: notification.eventType,
        bookingId: notification.bookingId,
        ambulanceId: notification.ambulanceId,
        priority: notification.priority,
      },
      'Notification recorded',
    );
    return Promise.resolve();
  }
}
