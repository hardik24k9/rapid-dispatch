import {
  domainEventSchema,
  type DomainEvent,
  type DomainEventType,
} from '@rapid-dispatch/contracts';

import type { Clock } from '../../shared/clock.js';
import type { Logger } from '../../shared/logging/logger.js';
import {
  InvalidEventError,
  QueueClosedError,
  systemScheduler,
  type EventHandler,
  type JobRecord,
  type PublishResult,
  type QueueProvider,
  type Scheduler,
  type ShutdownReport,
} from './queue-provider.js';

export interface InMemoryQueueOptions {
  /** Handlers run at the same time. A slow or failing handler never blocks other events. */
  concurrency: number;
  /** Finished job records kept for status lookups and duplicate detection. Oldest go first. */
  maxRetainedJobs: number;
  /** Default wait for running handlers during stop(). */
  stopTimeoutMs: number;
  scheduler: Scheduler;
}

export const DEFAULT_IN_MEMORY_QUEUE_OPTIONS: InMemoryQueueOptions = {
  concurrency: 4,
  maxRetainedJobs: 10_000,
  stopTimeoutMs: 5_000,
  scheduler: systemScheduler,
};

interface Job {
  record: JobRecord;
  event: DomainEvent | undefined;
}

type QueueState = 'created' | 'running' | 'stopping' | 'stopped';

/**
 * Single-process queue for local use.
 *
 * - Delivery is asynchronous: publish() returns before any handler runs.
 * - Each event is delivered once. A handler failure is logged and recorded as failed; there is
 *   no automatic retry and no dead-letter queue.
 * - Events live in memory only. They are lost if the process exits; stop() reports any that
 *   were not delivered as abandoned instead of treating them as done.
 */
export class InMemoryQueueProvider implements QueueProvider {
  private readonly options: InMemoryQueueOptions;
  private readonly handlers = new Map<DomainEventType, EventHandler>();
  private readonly jobs = new Map<string, Job>();
  private readonly ready: string[] = [];
  private readonly running = new Set<Promise<void>>();
  private readonly idleWaiters: (() => void)[] = [];
  private readonly finishedOrder: string[] = [];
  private state: QueueState = 'created';
  private succeeded = 0;
  private failed = 0;
  /** Jobs whose status is 'processing'. Abandoned handlers that are still running don't count. */
  private processing = 0;

  constructor(
    private readonly clock: Clock,
    private readonly logger: Logger,
    options: Partial<InMemoryQueueOptions> = {},
  ) {
    this.options = { ...DEFAULT_IN_MEMORY_QUEUE_OPTIONS, ...options };
    if (this.options.concurrency < 1) {
      throw new Error('Queue concurrency must be at least 1.');
    }
  }

  subscribe<T extends DomainEventType>(type: T, handler: EventHandler<T>): void {
    if (this.handlers.has(type)) {
      throw new Error(`A handler is already registered for ${type}.`);
    }
    this.handlers.set(type, handler as unknown as EventHandler);
  }

  publish(event: DomainEvent): Promise<PublishResult> {
    if (this.state === 'stopping' || this.state === 'stopped') {
      return Promise.reject(new QueueClosedError());
    }
    const parsed = domainEventSchema.safeParse(event);
    if (!parsed.success) {
      return Promise.reject(new InvalidEventError());
    }
    const valid = parsed.data;
    if (this.jobs.has(valid.eventId)) {
      this.logger.info(
        { eventId: valid.eventId, eventType: valid.type },
        'Duplicate event ignored',
      );
      return Promise.resolve('duplicate');
    }

    this.jobs.set(valid.eventId, {
      record: {
        id: valid.eventId,
        type: valid.type,
        status: 'queued',
        attempts: 0,
        createdAt: this.clock.now(),
        finishedAt: null,
        errorType: null,
      },
      event: valid,
    });
    this.ready.push(valid.eventId);
    // Deliver on a later turn of the event loop, so handlers never run inside publish() or
    // ahead of the code that published (for example, before an HTTP response is sent).
    setImmediate(() => {
      this.pump();
    });
    return Promise.resolve('enqueued');
  }

  start(): Promise<void> {
    if (this.state === 'created') {
      this.state = 'running';
      this.pump();
    }
    return Promise.resolve();
  }

  async stop(options: { timeoutMs?: number } = {}): Promise<ShutdownReport> {
    if (this.state === 'stopping' || this.state === 'stopped') {
      return this.report([]);
    }
    this.state = 'stopping';

    // Events that never started will not be delivered.
    const abandoned = this.ready.splice(0).map((id) => this.abandon(id));

    // Give running handlers a bounded time to finish.
    await this.waitForRunningHandlers(options.timeoutMs ?? this.options.stopTimeoutMs);
    for (const [id, job] of this.jobs) {
      if (job.record.status === 'processing') {
        abandoned.push(this.abandon(id));
      }
    }

    this.state = 'stopped';
    const report = this.report(abandoned);
    if (abandoned.length > 0) {
      this.logger.warn(
        { abandonedCount: abandoned.length, abandonedEventIds: abandoned },
        'Queue stopped before every event was delivered',
      );
    } else {
      this.logger.info({ succeeded: report.succeeded, failed: report.failed }, 'Queue stopped');
    }
    this.notifyIdle();
    return report;
  }

  whenIdle(): Promise<void> {
    if (this.isIdle()) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.idleWaiters.push(resolve);
    });
  }

  getJob(eventId: string): JobRecord | undefined {
    const job = this.jobs.get(eventId);
    return job === undefined ? undefined : { ...job.record };
  }

  private pump(): void {
    while (this.state === 'running' && this.running.size < this.options.concurrency) {
      const id = this.ready.shift();
      if (id === undefined) {
        break;
      }
      const job = this.jobs.get(id);
      if (job?.record.status !== 'queued') {
        continue;
      }
      const run = this.deliver(job).finally(() => {
        this.running.delete(run);
        this.pump();
      });
      this.running.add(run);
    }
    this.notifyIdle();
  }

  private async deliver(job: Job): Promise<void> {
    const { record, event } = job;
    record.status = 'processing';
    this.processing += 1;
    record.attempts += 1;
    const context = { eventId: record.id, eventType: record.type, attempt: record.attempts };

    const handler = this.handlers.get(record.type);
    if (handler === undefined || event === undefined) {
      this.finish(job, 'failed', 'NoSubscriber');
      this.logger.error(context, 'No handler is registered for this event type');
      return;
    }

    try {
      await handler(event, { attempt: record.attempts, enqueuedAt: record.createdAt });
      if (job.record.status === 'processing') {
        this.finish(job, 'succeeded', null);
      }
    } catch (error) {
      if (job.record.status === 'processing') {
        this.finish(job, 'failed', error instanceof Error ? error.name : typeof error);
        this.logger.error(
          { ...context, err: error },
          'Event handler failed; the event will not be retried',
        );
      }
    }
  }

  private finish(
    job: Job,
    status: 'succeeded' | 'failed' | 'abandoned',
    errorType: string | null,
  ): void {
    if (job.record.status === 'processing') {
      this.processing -= 1;
    }
    job.record.status = status;
    job.record.finishedAt = this.clock.now();
    job.record.errorType = errorType;
    job.event = undefined; // Payloads are not kept after the job is done.
    if (status === 'succeeded') {
      this.succeeded += 1;
    } else if (status === 'failed') {
      this.failed += 1;
    }
    this.finishedOrder.push(job.record.id);
    while (this.finishedOrder.length > this.options.maxRetainedJobs) {
      const oldest = this.finishedOrder.shift();
      if (oldest !== undefined) {
        this.jobs.delete(oldest);
      }
    }
  }

  private abandon(id: string): string {
    const job = this.jobs.get(id);
    if (job !== undefined) {
      this.finish(job, 'abandoned', null);
    }
    return id;
  }

  private async waitForRunningHandlers(timeoutMs: number): Promise<void> {
    if (this.running.size === 0) {
      return;
    }
    let timer: unknown;
    const timeout = new Promise<void>((resolve) => {
      timer = this.options.scheduler.setTimeout(resolve, timeoutMs);
    });
    await Promise.race([Promise.allSettled([...this.running]), timeout]);
    this.options.scheduler.clearTimeout(timer);
  }

  /**
   * Idle means no job is queued or processing, whatever the queue's state. Jobs published before
   * start() therefore keep the queue busy until they are delivered, or until stop() abandons them.
   */
  private isIdle(): boolean {
    return this.ready.length === 0 && this.processing === 0;
  }

  private notifyIdle(): void {
    if (!this.isIdle()) {
      return;
    }
    for (const resolve of this.idleWaiters.splice(0)) {
      resolve();
    }
  }

  private report(abandoned: string[]): ShutdownReport {
    return { succeeded: this.succeeded, failed: this.failed, abandoned };
  }
}
