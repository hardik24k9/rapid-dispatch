import type { BookingPriority, BookingStatus, DomainEvent } from '@rapid-dispatch/contracts';
import { describe, expect, it, vi } from 'vitest';

import type { Repositories } from '../../src/infrastructure/database/repositories.js';
import type { UnitOfWork } from '../../src/infrastructure/database/unit-of-work.js';
import type { PostCommitPublisher } from '../../src/infrastructure/queue/post-commit-publisher.js';
import type {
  LockedAmbulance,
  NearestAmbulance,
  NearestAmbulanceQuery,
} from '../../src/modules/ambulances/ambulance-repository.js';
import type {
  BookingDetailRecord,
  LockedBooking,
} from '../../src/modules/bookings/infrastructure/booking-repository.js';
import { DispatchService } from '../../src/modules/dispatch/application/dispatch-service.js';
import { AppError } from '../../src/shared/errors/app-error.js';

const BOOKING_ID = '7f9c2f61-7a1d-4bb8-9a51-2f5e8f9c1a00';
const HISTORY_ENTRY_ID = '2f1c6a3e-5b7d-4c1a-9e2f-0a1b2c3d4e5f';
const ALS: NearestAmbulance = { id: 'als-1', type: 'ALS', distanceMeters: 2_800 };
const BLS: NearestAmbulance = { id: 'bls-1', type: 'BLS', distanceMeters: 2_100 };

interface FakeOptions {
  priority?: BookingPriority;
  status?: BookingStatus;
  bookingExists?: boolean;
  /** Result of each lockNearestAvailable call, in order. */
  nearest?: (NearestAmbulance | null)[];
  /** Committed-state availability by type ('ANY' for no type). */
  available?: Partial<Record<'ALS' | 'BLS' | 'ANY', boolean>>;
  /** Successive answers per type, used before falling back to `available`. */
  availableSequence?: Partial<Record<'ALS' | 'BLS' | 'ANY', boolean[]>>;
  chosen?: LockedAmbulance | null;
  /** Errors thrown by lockForUpdate on successive attempts. */
  bookingLockErrors?: unknown[];
}

function fakeDispatch(options: FakeOptions = {}) {
  const nearestResults = [...(options.nearest ?? [])];
  const bookingLockErrors = [...(options.bookingLockErrors ?? [])];
  const availableSequence = {
    ALS: [...(options.availableSequence?.ALS ?? [])],
    BLS: [...(options.availableSequence?.BLS ?? [])],
    ANY: [...(options.availableSequence?.ANY ?? [])],
  };
  const lockedBooking: LockedBooking = {
    id: BOOKING_ID,
    status: options.status ?? 'REQUESTED',
    priority: options.priority ?? 'NORMAL',
    ambulanceId: null,
    pickupLatitude: 17.4375,
    pickupLongitude: 78.4482,
  };

  const calls = {
    nearest: [] as (NearestAmbulanceQuery | undefined)[],
    hasAvailable: [] as (string | undefined)[],
    claimedAmbulance: [] as string[],
    transactions: 0,
  };

  const repositories = {
    bookings: {
      lockForUpdate: vi.fn(() => {
        const error = bookingLockErrors.shift();
        if (error !== undefined) {
          return Promise.reject(error instanceof Error ? error : new Error('Unexpected non-error'));
        }
        return Promise.resolve(options.bookingExists === false ? null : lockedBooking);
      }),
      transition: vi.fn(() => Promise.resolve(true)),
      appendHistory: vi.fn(() => Promise.resolve(HISTORY_ENTRY_ID)),
      findDetailById: vi.fn(() =>
        Promise.resolve({
          id: BOOKING_ID,
          priority: lockedBooking.priority,
          ambulance: {
            id: calls.claimedAmbulance.at(-1) ?? 'none',
            type: 'ALS',
            vehicleNumber: 'TS09ZZ0001',
            callSign: null,
          },
        } as unknown as BookingDetailRecord),
      ),
    },
    ambulances: {
      lockNearestAvailable: vi.fn((_origin: unknown, query?: NearestAmbulanceQuery) => {
        calls.nearest.push(query);
        return Promise.resolve(nearestResults.shift() ?? null);
      }),
      hasAvailable: vi.fn((type?: 'ALS' | 'BLS') => {
        calls.hasAvailable.push(type);
        const sequenced = availableSequence[type ?? 'ANY'].shift();
        return Promise.resolve(sequenced ?? options.available?.[type ?? 'ANY'] ?? false);
      }),
      lockById: vi.fn(() => Promise.resolve(options.chosen ?? null)),
      markBusyIfAvailable: vi.fn((id: string) => {
        calls.claimedAmbulance.push(id);
        return Promise.resolve(true);
      }),
    },
  } as unknown as Repositories;

  const unitOfWork: UnitOfWork<Repositories> = {
    repositories,
    run: (work) => {
      calls.transactions += 1;
      return work(repositories);
    },
  };
  const pauses: number[] = [];
  const published: DomainEvent[] = [];
  const events: PostCommitPublisher = {
    publishCommitted: (event) => {
      published.push(event);
      return Promise.resolve();
    },
  };
  const service = new DispatchService(
    unitOfWork,
    { now: () => new Date('2026-12-12T09:00:00.000Z') },
    events,
    {
      sleep: (milliseconds) => {
        pauses.push(milliseconds);
        return Promise.resolve();
      },
    },
  );
  return { service, calls, pauses, published };
}

async function failureOf(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppError) {
      return error;
    }
    throw error;
  }
  throw new Error('Expected the promise to reject.');
}

const lockTimeout = Object.assign(new Error('lock timeout'), {
  name: 'PrismaClientKnownRequestError',
  code: 'P2010',
  meta: { driverAdapterError: { cause: { originalCode: '55P03' } } },
});

describe('automatic selection rules', () => {
  it('searches ALS only first for a CRITICAL booking and uses it', async () => {
    const { service, calls } = fakeDispatch({ priority: 'CRITICAL', nearest: [ALS] });
    await service.assign(BOOKING_ID);
    expect(calls.nearest).toEqual([{ type: 'ALS' }]);
    expect(calls.claimedAmbulance).toEqual(['als-1']);
  });

  it('never searches beyond ALS while an AVAILABLE ALS is locked, and reports contention', async () => {
    const { service, calls, pauses } = fakeDispatch({
      priority: 'CRITICAL',
      nearest: [null, null, null],
      available: { ALS: true, BLS: true, ANY: true },
    });

    const error = await failureOf(service.assign(BOOKING_ID));

    expect(error.code).toBe('ASSIGNMENT_CONTENDED');
    expect(error.status).toBe(409);
    expect(calls.nearest).toEqual([{ type: 'ALS' }, { type: 'ALS' }, { type: 'ALS' }]);
    expect(calls.claimedAmbulance).toEqual([]);
    expect(calls.transactions).toBe(3);
    expect(pauses).toEqual([25, 75]);
  });

  it('falls back with ALS still ranked first once committed state shows no AVAILABLE ALS', async () => {
    const { service, calls } = fakeDispatch({
      priority: 'CRITICAL',
      nearest: [null, BLS],
      available: { ALS: false },
    });
    await service.assign(BOOKING_ID);
    expect(calls.nearest).toEqual([{ type: 'ALS' }, { preferAls: true }]);
    expect(calls.hasAvailable).toEqual(['ALS', 'ALS']);
    expect(calls.claimedAmbulance).toEqual(['bls-1']);
  });

  it('discards a BLS fallback when an ALS has become AVAILABLE in the meantime, and retries', async () => {
    const { service, calls, pauses } = fakeDispatch({
      priority: 'CRITICAL',
      // Attempt 1: no ALS lockable, fallback finds BLS. Attempt 2: the ALS can now be locked.
      nearest: [null, BLS, ALS],
      availableSequence: { ALS: [false, true] },
    });

    await service.assign(BOOKING_ID);

    expect(calls.nearest).toEqual([{ type: 'ALS' }, { preferAls: true }, { type: 'ALS' }]);
    expect(calls.hasAvailable).toEqual(['ALS', 'ALS']);
    expect(calls.claimedAmbulance).toEqual(['als-1']);
    expect(calls.transactions).toBe(2);
    expect(pauses).toEqual([25]);
  });

  it('keeps an ALS found by the fallback without checking again', async () => {
    const { service, calls } = fakeDispatch({
      priority: 'CRITICAL',
      nearest: [null, ALS],
      available: { ALS: false },
    });
    await service.assign(BOOKING_ID);
    expect(calls.hasAvailable).toEqual(['ALS']);
    expect(calls.claimedAmbulance).toEqual(['als-1']);
  });

  it.each(['URGENT', 'NORMAL'] as const)(
    'searches every type for a %s booking',
    async (priority) => {
      const { service, calls } = fakeDispatch({ priority, nearest: [BLS] });
      await service.assign(BOOKING_ID);
      expect(calls.nearest).toEqual([undefined]);
      expect(calls.hasAvailable).toEqual([]);
    },
  );

  it('reports NO_AMBULANCE_AVAILABLE without retrying when nothing is AVAILABLE', async () => {
    const { service, calls, pauses } = fakeDispatch({ priority: 'NORMAL', nearest: [null] });
    const error = await failureOf(service.assign(BOOKING_ID));
    expect(error.code).toBe('NO_AMBULANCE_AVAILABLE');
    expect(error.details).toEqual({ retryable: true });
    expect(calls.transactions).toBe(1);
    expect(pauses).toEqual([]);
  });

  it('retries when AVAILABLE ambulances exist but are all locked, then succeeds', async () => {
    const { service, calls, pauses } = fakeDispatch({
      priority: 'NORMAL',
      nearest: [null, BLS],
      available: { ANY: true },
    });
    await service.assign(BOOKING_ID);
    expect(calls.transactions).toBe(2);
    expect(pauses).toEqual([25]);
  });
});

describe('retry policy', () => {
  it('retries a lock timeout in a fresh transaction', async () => {
    const { service, calls, pauses } = fakeDispatch({
      nearest: [BLS],
      bookingLockErrors: [lockTimeout],
    });
    await service.assign(BOOKING_ID);
    expect(calls.transactions).toBe(2);
    expect(pauses).toEqual([25]);
  });

  it('gives up after three attempts with a retryable 409', async () => {
    const { service, calls } = fakeDispatch({
      bookingLockErrors: [lockTimeout, lockTimeout, lockTimeout],
    });
    const error = await failureOf(service.assign(BOOKING_ID));
    expect(error.code).toBe('ASSIGNMENT_CONTENDED');
    expect(error.details).toEqual({ retryable: true });
    expect(calls.transactions).toBe(3);
  });

  it('does not retry ordinary failures', async () => {
    const { service, calls } = fakeDispatch({ bookingExists: false });
    expect((await failureOf(service.assign(BOOKING_ID))).code).toBe('BOOKING_NOT_FOUND');
    expect(calls.transactions).toBe(1);
  });

  it('rejects a booking that is not REQUESTED before looking for an ambulance', async () => {
    const { service, calls } = fakeDispatch({ status: 'ASSIGNED', nearest: [BLS] });
    expect((await failureOf(service.assign(BOOKING_ID))).code).toBe('BOOKING_NOT_ASSIGNABLE');
    expect(calls.nearest).toEqual([]);
  });
});

describe('dispatcher-selected ambulance', () => {
  it('refuses BLS for a CRITICAL booking while an ALS is AVAILABLE', async () => {
    const { service, calls } = fakeDispatch({
      priority: 'CRITICAL',
      chosen: { id: 'bls-1', type: 'BLS', status: 'AVAILABLE' },
      available: { ALS: true },
    });
    expect((await failureOf(service.assign(BOOKING_ID, 'bls-1'))).code).toBe('ALS_REQUIRED');
    expect(calls.claimedAmbulance).toEqual([]);
  });

  it('accepts BLS for a CRITICAL booking when no ALS is AVAILABLE', async () => {
    const { service, calls } = fakeDispatch({
      priority: 'CRITICAL',
      chosen: { id: 'bls-1', type: 'BLS', status: 'AVAILABLE' },
      available: { ALS: false },
    });
    await service.assign(BOOKING_ID, 'bls-1');
    expect(calls.claimedAmbulance).toEqual(['bls-1']);
  });

  it('refuses a BUSY ambulance and an unknown one', async () => {
    const busy = fakeDispatch({ chosen: { id: 'bls-1', type: 'BLS', status: 'BUSY' } });
    expect((await failureOf(busy.service.assign(BOOKING_ID, 'bls-1'))).code).toBe(
      'AMBULANCE_NOT_AVAILABLE',
    );
    const missing = fakeDispatch({ chosen: null });
    expect((await failureOf(missing.service.assign(BOOKING_ID, 'nope'))).code).toBe(
      'AMBULANCE_NOT_FOUND',
    );
  });

  it('never runs automatic selection when an ambulance is named', async () => {
    const { service, calls } = fakeDispatch({
      chosen: { id: 'als-1', type: 'ALS', status: 'AVAILABLE' },
    });
    await service.assign(BOOKING_ID, 'als-1');
    expect(calls.nearest).toEqual([]);
  });
});

describe('event publishing', () => {
  it('publishes BOOKING_ASSIGNED once, after the transaction, keyed by the history entry id', async () => {
    const { service, published, calls } = fakeDispatch({ priority: 'CRITICAL', nearest: [ALS] });
    await service.assign(BOOKING_ID);
    expect(calls.transactions).toBe(1);
    expect(published).toEqual([
      {
        type: 'BOOKING_ASSIGNED',
        eventId: HISTORY_ENTRY_ID,
        occurredAt: '2026-12-12T09:00:00.000Z',
        bookingId: BOOKING_ID,
        bookingStatus: 'ASSIGNED',
        priority: 'CRITICAL',
        ambulanceId: 'als-1',
        ambulanceType: 'ALS',
        vehicleNumber: 'TS09ZZ0001',
      },
    ]);
  });

  it.each([
    ['no ambulance is available', { nearest: [null] }],
    ['the booking does not exist', { bookingExists: false }],
    ['the booking is not REQUESTED', { status: 'CANCELLED' as const, nearest: [BLS] }],
  ])('publishes nothing when %s', async (_label, options) => {
    const { service, published } = fakeDispatch(options);
    await expect(service.assign(BOOKING_ID)).rejects.toBeInstanceOf(AppError);
    expect(published).toEqual([]);
  });

  it('publishes nothing while attempts are contended, and once on the attempt that commits', async () => {
    const { service, published } = fakeDispatch({
      priority: 'CRITICAL',
      nearest: [null, ALS],
      available: { ALS: true },
    });
    await service.assign(BOOKING_ID);
    expect(published).toHaveLength(1);
  });
});
