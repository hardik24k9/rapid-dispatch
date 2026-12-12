import type { DomainEvent, DomainEventType } from '@rapid-dispatch/contracts';

/**
 * Provider-independent event queue. The in-memory provider implements it today; an SQS adapter
 * can implement it later without changes to publishers or consumers.
 */

export type PublishResult = 'enqueued' | 'duplicate';

/** Accepts domain events for asynchronous delivery. */
export interface EventPublisher {
  /** Validates and enqueues an event. An event whose eventId was already accepted is ignored. */
  publish(event: DomainEvent): Promise<PublishResult>;
}

export type EventHandler<T extends DomainEventType = DomainEventType> = (
  event: Extract<DomainEvent, { type: T }>,
  delivery: DeliveryInfo,
) => Promise<void>;

export interface DeliveryInfo {
  /** 1 for the first delivery. Kept so handlers stay correct under future at-least-once delivery. */
  attempt: number;
  enqueuedAt: Date;
}

/** Delivers events to handlers. Handlers must be idempotent: a future SQS adapter may redeliver. */
export interface EventSubscriber {
  /** Registers the handler for one event type. Call before start(). */
  subscribe<T extends DomainEventType>(type: T, handler: EventHandler<T>): void;
  start(): Promise<void>;
  /**
   * Stops accepting events, waits up to `timeoutMs` for running handlers, and reports every
   * event that was not delivered as abandoned. Undelivered events are never counted as delivered.
   */
  stop(options?: { timeoutMs?: number }): Promise<ShutdownReport>;
}

export interface QueueProvider extends EventPublisher, EventSubscriber {
  /**
   * Resolves once no job is queued or processing. Events published before start() keep it
   * pending until they are delivered, or until stop() reports them as abandoned.
   */
  whenIdle(): Promise<void>;
  getJob(eventId: string): JobRecord | undefined;
}

export type JobStatus =
  | 'queued'
  | 'processing'
  | 'succeeded'
  /** The handler threw, or no handler was registered. Not retried. */
  | 'failed'
  /** Not delivered because the queue stopped first. */
  | 'abandoned';

export interface JobRecord {
  /** The event id. */
  id: string;
  type: DomainEventType;
  status: JobStatus;
  attempts: number;
  createdAt: Date;
  finishedAt: Date | null;
  /** Error class of the failure, for diagnosis. Never the payload or error details. */
  errorType: string | null;
}

export interface ShutdownReport {
  succeeded: number;
  failed: number;
  /** Event ids that were queued or still running when the queue stopped. */
  abandoned: string[];
}

export class QueueClosedError extends Error {
  constructor() {
    super('The queue is not accepting events.');
    this.name = 'QueueClosedError';
  }
}

export class InvalidEventError extends Error {
  constructor() {
    super('The event does not match its contract.');
    this.name = 'InvalidEventError';
  }
}

/** Timer functions, injected so tests can control the shutdown timeout. */
export interface Scheduler {
  setTimeout(callback: () => void, milliseconds: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const systemScheduler: Scheduler = {
  setTimeout: (callback, milliseconds) => setTimeout(callback, milliseconds),
  clearTimeout: (handle) => {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  },
};
