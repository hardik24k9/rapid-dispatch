import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestPool, truncateAllTables } from './support/test-database.js';

// Direct PostgreSQL inserts: these prove the database itself rejects whitespace-only and
// untrimmed values, independently of the API's own validation.

const CHECK_VIOLATION = '23514';

const pool = createTestPool();

beforeEach(async () => {
  await truncateAllTables(pool);
});

afterAll(async () => {
  await pool.end();
});

function insertAmbulance(vehicleNumber: string, callSign: string | null = null): Promise<unknown> {
  return pool.query(
    `INSERT INTO ambulance (vehicle_number, call_sign, type, latitude, longitude)
     VALUES ($1, $2, 'BLS', 17.44, 78.38)`,
    [vehicleNumber, callSign],
  );
}

function insertBooking(fields: {
  patientName?: string;
  patientPhone?: string;
  destinationHospital?: string;
}): Promise<unknown> {
  return pool.query(
    `INSERT INTO booking (patient_name, patient_phone, pickup_latitude, pickup_longitude,
                          destination_hospital, priority)
     VALUES ($1, $2, 17.44, 78.38, $3, 'NORMAL')`,
    [
      fields.patientName ?? 'Synthetic Patient',
      fields.patientPhone ?? '+910000000000',
      fields.destinationHospital ?? 'Synthetic General Hospital',
    ],
  );
}

async function expectCheckViolation(promise: Promise<unknown>, constraint: string): Promise<void> {
  await expect(promise).rejects.toMatchObject({ code: CHECK_VIOLATION, constraint });
}

const WHITESPACE_ONLY: readonly (readonly [string, string])[] = [
  ['a tab', '\t'],
  ['a newline', '\n'],
  ['a carriage return and newline', '\r\n'],
  ['tabs and newlines', '\t\n\t\n'],
  ['spaces, a tab and a newline', ' \t \n '],
  ['a vertical tab and form feed', '\v\f'],
];

describe('ambulance vehicle_number', () => {
  it.each(WHITESPACE_ONLY)('rejects %s', async (_label, value) => {
    await expectCheckViolation(insertAmbulance(value), 'ambulance_vehicle_number_normalized_check');
  });

  it.each([
    ['a trailing newline', 'TS09ZZ0101\n'],
    ['a leading tab', '\tTS09ZZ0102'],
    ['a trailing carriage return', 'TS09ZZ0103\r'],
    ['an inner tab', 'TS09\tZZ0104'],
    ['an inner newline', 'TS09\nZZ0105'],
    ['a trailing space', 'TS09ZZ0106 '],
    ['lower-case letters', 'ts09zz0107'],
  ])('rejects a vehicle number with %s', async (_label, value) => {
    await expectCheckViolation(insertAmbulance(value), 'ambulance_vehicle_number_normalized_check');
  });

  it.each(['TS09ZZ0108', 'KA 01 AB 1234', 'FLEET-7', 'X'])(
    'accepts the normalized vehicle number %j',
    async (value) => {
      await insertAmbulance(value);
    },
  );
});

describe('ambulance call_sign', () => {
  it.each(WHITESPACE_ONLY)('rejects %s', async (_label, value) => {
    await expectCheckViolation(
      insertAmbulance('TS09ZZ0201', value),
      'ambulance_call_sign_not_blank_check',
    );
  });

  it.each([
    ['a trailing newline', 'ALS-01\n'],
    ['a leading tab', '\tALS-01'],
    ['an inner tab', 'ALS\t01'],
  ])('rejects a call sign with %s', async (_label, value) => {
    await expectCheckViolation(
      insertAmbulance('TS09ZZ0202', value),
      'ambulance_call_sign_not_blank_check',
    );
  });

  it('still allows no call sign, and a normal one', async () => {
    await insertAmbulance('TS09ZZ0203', null);
    await insertAmbulance('TS09ZZ0204', 'ALS 01');
  });
});

describe('booking text fields', () => {
  it.each(WHITESPACE_ONLY)('rejects a patient name of %s', async (_label, value) => {
    await expectCheckViolation(
      insertBooking({ patientName: value }),
      'booking_patient_name_not_blank_check',
    );
  });

  it.each(WHITESPACE_ONLY)('rejects a patient phone of %s', async (_label, value) => {
    await expectCheckViolation(
      insertBooking({ patientPhone: value }),
      'booking_patient_phone_not_blank_check',
    );
  });

  it.each(WHITESPACE_ONLY)('rejects a destination hospital of %s', async (_label, value) => {
    await expectCheckViolation(
      insertBooking({ destinationHospital: value }),
      'booking_destination_hospital_not_blank_check',
    );
  });

  it('accepts ordinary values', async () => {
    await insertBooking({});
    const { rows } = await pool.query<{ count: string }>('SELECT count(*) FROM booking');
    expect(rows[0]?.count).toBe('1');
  });
});
