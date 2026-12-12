import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestPool, truncateAllTables } from './support/test-database.js';

type BookingStatus =
  'REQUESTED' | 'ASSIGNED' | 'EN_ROUTE' | 'AT_PICKUP' | 'TO_HOSPITAL' | 'COMPLETED' | 'CANCELLED';

const ACTIVE_STATUSES = ['ASSIGNED', 'EN_ROUTE', 'AT_PICKUP', 'TO_HOSPITAL'] as const;
const STATUSES_REQUIRING_AMBULANCE = [...ACTIVE_STATUSES, 'COMPLETED'] as const;

const UNIQUE_VIOLATION = '23505';
const CHECK_VIOLATION = '23514';
const FOREIGN_KEY_VIOLATION = '23503';
const INVALID_TEXT_REPRESENTATION = '22P02';

const pool = createTestPool();

beforeEach(async () => {
  await truncateAllTables(pool);
});

afterAll(async () => {
  await pool.end();
});

async function expectViolation(
  promise: Promise<unknown>,
  code: string,
  constraint?: string,
): Promise<void> {
  await expect(promise).rejects.toMatchObject(
    constraint === undefined ? { code } : { code, constraint },
  );
}

interface AmbulanceInput {
  vehicleNumber?: string;
  callSign?: string | null;
  type?: string;
  latitude?: number;
  longitude?: number;
}

let vehicleSequence = 0;

async function insertAmbulance(input: AmbulanceInput = {}): Promise<string> {
  vehicleSequence += 1;
  const result = await pool.query<{ id: string }>(
    `INSERT INTO ambulance (vehicle_number, call_sign, type, latitude, longitude)
     VALUES ($1, $2, $3::ambulance_type, $4, $5)
     RETURNING id`,
    [
      input.vehicleNumber ?? `TEST${String(vehicleSequence).padStart(4, '0')}`,
      input.callSign ?? null,
      input.type ?? 'BLS',
      input.latitude ?? 17.4401,
      input.longitude ?? 78.3489,
    ],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new Error('Ambulance insert returned no row.');
  }
  return row.id;
}

interface BookingInput {
  status: BookingStatus;
  ambulanceId?: string | null;
  assignedAt?: Date | null;
  completedAt?: Date | null;
  cancelledAt?: Date | null;
  pickupLatitude?: number;
  pickupLongitude?: number;
}

/** Inserts a booking. Timestamps default to values consistent with the given status. */
async function insertBooking(input: BookingInput): Promise<string> {
  const now = new Date();
  const ambulanceId = input.ambulanceId ?? null;
  const result = await pool.query<{ id: string }>(
    `INSERT INTO booking (
       patient_name, patient_phone, pickup_latitude, pickup_longitude, destination_hospital,
       priority, status, ambulance_id, assigned_at, completed_at, cancelled_at
     )
     VALUES ($1, $2, $3, $4, $5, $6::booking_priority, $7::booking_status, $8, $9, $10, $11)
     RETURNING id`,
    [
      'Synthetic Patient',
      '+910000000000',
      input.pickupLatitude ?? 17.4375,
      input.pickupLongitude ?? 78.4482,
      'Synthetic General Hospital',
      'NORMAL',
      input.status,
      ambulanceId,
      input.assignedAt !== undefined ? input.assignedAt : ambulanceId === null ? null : now,
      input.completedAt !== undefined
        ? input.completedAt
        : input.status === 'COMPLETED'
          ? now
          : null,
      input.cancelledAt !== undefined
        ? input.cancelledAt
        : input.status === 'CANCELLED'
          ? now
          : null,
    ],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new Error('Booking insert returned no row.');
  }
  return row.id;
}

async function insertHistory(
  bookingId: string,
  fromStatus: BookingStatus | null,
  toStatus: BookingStatus,
): Promise<void> {
  await pool.query(
    `INSERT INTO booking_status_history (booking_id, from_status, to_status)
     VALUES ($1, $2::booking_status, $3::booking_status)`,
    [bookingId, fromStatus, toStatus],
  );
}

describe('ambulance constraints', () => {
  it('accepts a valid ambulance and fills database defaults', async () => {
    const id = await insertAmbulance({
      vehicleNumber: 'TS09ZZ9001',
      callSign: 'ALS-99',
      type: 'ALS',
    });
    const { rows } = await pool.query<{ status: string; created_at: Date; updated_at: Date }>(
      'SELECT status, created_at, updated_at FROM ambulance WHERE id = $1',
      [id],
    );
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(rows[0]?.status).toBe('AVAILABLE');
    expect(rows[0]?.created_at).toBeInstanceOf(Date);
    expect(rows[0]?.updated_at).toBeInstanceOf(Date);
  });

  it('rejects a duplicate vehicle number', async () => {
    await insertAmbulance({ vehicleNumber: 'TS09ZZ9002' });
    await expectViolation(
      insertAmbulance({ vehicleNumber: 'TS09ZZ9002' }),
      UNIQUE_VIOLATION,
      'ambulance_vehicle_number_key',
    );
  });

  it('rejects a duplicate non-null call sign', async () => {
    await insertAmbulance({ callSign: 'BLS-99' });
    await expectViolation(
      insertAmbulance({ callSign: 'BLS-99' }),
      UNIQUE_VIOLATION,
      'ambulance_call_sign_key',
    );
  });

  it('allows many ambulances without a call sign', async () => {
    await insertAmbulance({ callSign: null });
    await insertAmbulance({ callSign: null });
    await insertAmbulance({ callSign: null });
    const { rows } = await pool.query<{ count: string }>(
      'SELECT count(*) FROM ambulance WHERE call_sign IS NULL',
    );
    expect(rows[0]?.count).toBe('3');
  });

  it.each([
    ['lowercase', 'ts09zz9003'],
    ['leading whitespace', ' TS09ZZ9003'],
    ['trailing whitespace', 'TS09ZZ9003 '],
    ['empty', ''],
  ])('rejects a vehicle number that is not normalized (%s)', async (_label, vehicleNumber) => {
    await expectViolation(
      insertAmbulance({ vehicleNumber }),
      CHECK_VIOLATION,
      'ambulance_vehicle_number_normalized_check',
    );
  });

  it('accepts vehicle numbers in other formats once normalized', async () => {
    await insertAmbulance({ vehicleNumber: 'KA 01 AB 1234' });
    await insertAmbulance({ vehicleNumber: 'FLEET-7' });
  });

  it.each([
    ['blank', '   '],
    ['untrimmed', ' ALS-01'],
  ])('rejects a %s call sign', async (_label, callSign) => {
    await expectViolation(
      insertAmbulance({ callSign }),
      CHECK_VIOLATION,
      'ambulance_call_sign_not_blank_check',
    );
  });

  it.each([
    ['latitude above 90', { latitude: 90.0001 }, 'ambulance_latitude_range_check'],
    ['latitude below -90', { latitude: -90.0001 }, 'ambulance_latitude_range_check'],
    ['latitude NaN', { latitude: Number.NaN }, 'ambulance_latitude_range_check'],
    ['longitude above 180', { longitude: 180.0001 }, 'ambulance_longitude_range_check'],
    ['longitude below -180', { longitude: -180.0001 }, 'ambulance_longitude_range_check'],
    [
      'longitude infinite',
      { longitude: Number.POSITIVE_INFINITY },
      'ambulance_longitude_range_check',
    ],
  ])('rejects %s', async (_label, coordinates, constraint) => {
    await expectViolation(insertAmbulance(coordinates), CHECK_VIOLATION, constraint);
  });

  it('accepts boundary coordinates', async () => {
    await insertAmbulance({ latitude: 90, longitude: 180 });
    await insertAmbulance({ latitude: -90, longitude: -180 });
  });

  it('rejects an unknown ambulance type', async () => {
    await expectViolation(insertAmbulance({ type: 'MICU' }), INVALID_TEXT_REPRESENTATION);
  });
});

describe('booking lifecycle constraints', () => {
  it('accepts a REQUESTED booking without an ambulance', async () => {
    await insertBooking({ status: 'REQUESTED' });
  });

  it('rejects a REQUESTED booking with an ambulance', async () => {
    const ambulanceId = await insertAmbulance();
    await expectViolation(
      insertBooking({ status: 'REQUESTED', ambulanceId }),
      CHECK_VIOLATION,
      'booking_ambulance_matches_status_check',
    );
  });

  it.each(STATUSES_REQUIRING_AMBULANCE)(
    'rejects a %s booking without an ambulance',
    async (status) => {
      await expectViolation(
        insertBooking({ status }),
        CHECK_VIOLATION,
        'booking_ambulance_matches_status_check',
      );
    },
  );

  it.each(STATUSES_REQUIRING_AMBULANCE)(
    'accepts a %s booking with an ambulance',
    async (status) => {
      const ambulanceId = await insertAmbulance();
      await insertBooking({ status, ambulanceId });
    },
  );

  it('accepts a CANCELLED booking without an ambulance (cancelled while REQUESTED)', async () => {
    await insertBooking({ status: 'CANCELLED' });
  });

  it('accepts a CANCELLED booking that keeps its ambulance (cancelled after assignment)', async () => {
    const ambulanceId = await insertAmbulance();
    await insertBooking({ status: 'CANCELLED', ambulanceId });
  });

  it('rejects an unknown booking status', async () => {
    await expectViolation(
      insertBooking({ status: 'LOST' as BookingStatus }),
      INVALID_TEXT_REPRESENTATION,
    );
  });

  it('rejects invalid pickup coordinates', async () => {
    await expectViolation(
      insertBooking({ status: 'REQUESTED', pickupLatitude: 91 }),
      CHECK_VIOLATION,
      'booking_pickup_latitude_range_check',
    );
    await expectViolation(
      insertBooking({ status: 'REQUESTED', pickupLongitude: -181 }),
      CHECK_VIOLATION,
      'booking_pickup_longitude_range_check',
    );
  });
});

describe('booking timestamp constraints', () => {
  it('rejects an ambulance without assigned_at', async () => {
    const ambulanceId = await insertAmbulance();
    await expectViolation(
      insertBooking({ status: 'ASSIGNED', ambulanceId, assignedAt: null }),
      CHECK_VIOLATION,
      'booking_assigned_at_matches_ambulance_check',
    );
  });

  it('rejects assigned_at without an ambulance', async () => {
    await expectViolation(
      insertBooking({ status: 'REQUESTED', assignedAt: new Date() }),
      CHECK_VIOLATION,
      'booking_assigned_at_matches_ambulance_check',
    );
  });

  it('rejects a COMPLETED booking without completed_at', async () => {
    const ambulanceId = await insertAmbulance();
    await expectViolation(
      insertBooking({ status: 'COMPLETED', ambulanceId, completedAt: null }),
      CHECK_VIOLATION,
      'booking_completed_at_matches_status_check',
    );
  });

  it('rejects completed_at on a booking that is not COMPLETED', async () => {
    const ambulanceId = await insertAmbulance();
    await expectViolation(
      insertBooking({ status: 'TO_HOSPITAL', ambulanceId, completedAt: new Date() }),
      CHECK_VIOLATION,
      'booking_completed_at_matches_status_check',
    );
  });

  it('rejects a CANCELLED booking without cancelled_at', async () => {
    await expectViolation(
      insertBooking({ status: 'CANCELLED', cancelledAt: null }),
      CHECK_VIOLATION,
      'booking_cancelled_at_matches_status_check',
    );
  });

  it('rejects cancelled_at on a booking that is not CANCELLED', async () => {
    await expectViolation(
      insertBooking({ status: 'REQUESTED', cancelledAt: new Date() }),
      CHECK_VIOLATION,
      'booking_cancelled_at_matches_status_check',
    );
  });

  it('stores every timestamp column as timestamptz (UTC instants)', async () => {
    const { rows } = await pool.query<{
      table_name: string;
      column_name: string;
      data_type: string;
    }>(
      `SELECT table_name, column_name, data_type
         FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name IN ('ambulance', 'booking', 'booking_status_history')
          AND column_name LIKE '%\\_at' ESCAPE '\\'`,
    );
    expect(rows.length).toBe(8);
    for (const row of rows) {
      expect(row.data_type, `${row.table_name}.${row.column_name}`).toBe(
        'timestamp with time zone',
      );
    }
  });
});

describe('one active booking per ambulance', () => {
  it.each(ACTIVE_STATUSES)(
    'rejects a second active booking (%s) for the same ambulance',
    async (status) => {
      const ambulanceId = await insertAmbulance();
      await insertBooking({ status: 'ASSIGNED', ambulanceId });
      await expectViolation(
        insertBooking({ status, ambulanceId }),
        UNIQUE_VIOLATION,
        'booking_one_active_booking_per_ambulance_key',
      );
    },
  );

  it('lets completed and cancelled bookings keep the same ambulance alongside one active booking', async () => {
    const ambulanceId = await insertAmbulance();
    await insertBooking({ status: 'COMPLETED', ambulanceId });
    await insertBooking({ status: 'COMPLETED', ambulanceId });
    await insertBooking({ status: 'CANCELLED', ambulanceId });
    await insertBooking({ status: 'EN_ROUTE', ambulanceId });

    const { rows } = await pool.query<{ count: string }>(
      'SELECT count(*) FROM booking WHERE ambulance_id = $1',
      [ambulanceId],
    );
    expect(rows[0]?.count).toBe('4');
  });

  it('allows different ambulances to have their own active bookings', async () => {
    const first = await insertAmbulance();
    const second = await insertAmbulance();
    await insertBooking({ status: 'ASSIGNED', ambulanceId: first });
    await insertBooking({ status: 'AT_PICKUP', ambulanceId: second });
  });

  it('rejects moving an old booking back to an active status while another is active', async () => {
    const ambulanceId = await insertAmbulance();
    const completedId = await insertBooking({ status: 'COMPLETED', ambulanceId });
    await insertBooking({ status: 'ASSIGNED', ambulanceId });
    await expectViolation(
      pool.query(`UPDATE booking SET status = 'TO_HOSPITAL', completed_at = NULL WHERE id = $1`, [
        completedId,
      ]),
      UNIQUE_VIOLATION,
      'booking_one_active_booking_per_ambulance_key',
    );
  });

  it('refuses to delete an ambulance that bookings still reference', async () => {
    const ambulanceId = await insertAmbulance();
    await insertBooking({ status: 'COMPLETED', ambulanceId });
    await expectViolation(
      pool.query('DELETE FROM ambulance WHERE id = $1', [ambulanceId]),
      FOREIGN_KEY_VIOLATION,
      'booking_ambulance_id_fkey',
    );
  });
});

describe('booking status history constraints', () => {
  it('accepts NULL -> REQUESTED followed by later transitions', async () => {
    const bookingId = await insertBooking({ status: 'REQUESTED' });
    await insertHistory(bookingId, null, 'REQUESTED');
    await insertHistory(bookingId, 'REQUESTED', 'ASSIGNED');
    await insertHistory(bookingId, 'ASSIGNED', 'CANCELLED');

    const { rows } = await pool.query<{
      from_status: string | null;
      to_status: string;
      changed_at: Date;
    }>(
      'SELECT from_status, to_status, changed_at FROM booking_status_history WHERE booking_id = $1 ORDER BY changed_at, id',
      [bookingId],
    );
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row.changed_at).toBeInstanceOf(Date);
    }
  });

  it('rejects a second initial entry for the same booking', async () => {
    const bookingId = await insertBooking({ status: 'REQUESTED' });
    await insertHistory(bookingId, null, 'REQUESTED');
    await expectViolation(
      insertHistory(bookingId, null, 'REQUESTED'),
      UNIQUE_VIOLATION,
      'booking_status_history_one_initial_entry_key',
    );
  });

  it('allows each booking its own initial entry', async () => {
    const first = await insertBooking({ status: 'REQUESTED' });
    const second = await insertBooking({ status: 'REQUESTED' });
    await insertHistory(first, null, 'REQUESTED');
    await insertHistory(second, null, 'REQUESTED');
  });

  it('rejects an entry whose from and to statuses are identical', async () => {
    const bookingId = await insertBooking({ status: 'REQUESTED' });
    await expectViolation(
      insertHistory(bookingId, 'ASSIGNED', 'ASSIGNED'),
      CHECK_VIOLATION,
      'booking_status_history_change_check',
    );
  });

  it('rejects an initial entry that is not NULL -> REQUESTED', async () => {
    const bookingId = await insertBooking({ status: 'REQUESTED' });
    await expectViolation(
      insertHistory(bookingId, null, 'ASSIGNED'),
      CHECK_VIOLATION,
      'booking_status_history_initial_entry_check',
    );
  });

  it('rejects history for a booking that does not exist', async () => {
    await expectViolation(
      insertHistory('00000000-0000-4000-8000-000000000000', null, 'REQUESTED'),
      FOREIGN_KEY_VIOLATION,
      'booking_status_history_booking_id_fkey',
    );
  });
});
