import { Writable } from 'node:stream';

import type { BookingPriority, BookingStatus } from '@rapid-dispatch/contracts';
import request from 'supertest';

import {
  createApplication,
  type Application,
  type ApplicationOptions,
} from '../../../src/composition-root.js';
import { loadConfig } from '../../../src/config/env.js';
import type { Clock } from '../../../src/shared/clock.js';
import { getTestDatabaseUrl } from './test-database.js';

export interface TestApplication extends Application {
  /** Every line the application logged, for checking that no patient data is written. */
  readonly logs: string[];
}

/** Builds the real application against the guarded rapid_dispatch_test database. */
export function createTestApplication(
  options: Omit<ApplicationOptions, 'logDestination'> = {},
): TestApplication {
  const logs: string[] = [];
  const logDestination = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      logs.push(chunk.toString());
      callback();
    },
  });
  const config = loadConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'info',
    DATABASE_URL: getTestDatabaseUrl(),
    RATE_LIMIT_MAX: '100000',
    RATE_LIMIT_WRITE_MAX: '100000',
  });
  return { ...createApplication(config, { ...options, logDestination }), logs };
}

/** A controllable clock: each call returns the current value, which tests can move. */
export class ManualClock implements Clock {
  private current: Date;

  constructor(start: string) {
    this.current = new Date(start);
  }

  now(): Date {
    return new Date(this.current);
  }

  set(value: string): void {
    this.current = new Date(value);
  }

  advance(milliseconds: number): void {
    this.current = new Date(this.current.getTime() + milliseconds);
  }
}

export const SENTINEL_PATIENT_NAME = 'Sentinel Synthetic Patient';
export const SENTINEL_PATIENT_PHONE = '+91 90000 12345';

export interface BookingInput {
  patientName: string;
  patientPhone: string;
  pickupLatitude: number;
  pickupLongitude: number;
  destinationHospital: string;
  priority: BookingPriority;
}

export function bookingInput(overrides: Partial<BookingInput> = {}): BookingInput {
  return {
    patientName: SENTINEL_PATIENT_NAME,
    patientPhone: SENTINEL_PATIENT_PHONE,
    pickupLatitude: 17.4375,
    pickupLongitude: 78.4482,
    destinationHospital: 'Synthetic General Hospital',
    priority: 'NORMAL',
    ...overrides,
  };
}

/** Creates a booking through the API and returns its id. */
export async function createBooking(
  app: Application['app'],
  overrides: Partial<BookingInput> = {},
): Promise<string> {
  const response = await request(app).post('/bookings').send(bookingInput(overrides)).expect(201);
  return (response.body as { data: { id: string } }).data.id;
}

let vehicleSequence = 0;

/** Inserts an ambulance directly and returns its id. */
export async function insertAmbulance(
  application: Application,
  overrides: {
    type?: 'ALS' | 'BLS';
    status?: 'AVAILABLE' | 'BUSY';
    vehicleNumber?: string;
    latitude?: number;
    longitude?: number;
  } = {},
): Promise<string> {
  vehicleSequence += 1;
  const ambulance = await application.prisma.ambulance.create({
    data: {
      vehicleNumber: overrides.vehicleNumber ?? `TST${String(vehicleSequence).padStart(5, '0')}`,
      type: overrides.type ?? 'BLS',
      status: overrides.status ?? 'AVAILABLE',
      latitude: overrides.latitude ?? 17.44,
      longitude: overrides.longitude ?? 78.38,
    },
  });
  return ambulance.id;
}

/** Inserts a booking directly in any lifecycle state, with timestamps consistent with it. */
export async function insertBooking(
  application: Application,
  input: {
    status: BookingStatus;
    priority?: BookingPriority;
    ambulanceId?: string;
    createdAt?: Date;
  },
): Promise<string> {
  const now = input.createdAt ?? new Date();
  const booking = await application.prisma.booking.create({
    data: {
      ...bookingInput({ priority: input.priority ?? 'NORMAL' }),
      status: input.status,
      ambulanceId: input.ambulanceId ?? null,
      assignedAt: input.ambulanceId === undefined ? null : now,
      completedAt: input.status === 'COMPLETED' ? now : null,
      cancelledAt: input.status === 'CANCELLED' ? now : null,
      createdAt: now,
      updatedAt: now,
    },
  });
  return booking.id;
}

/** Checks that no log line contains the synthetic patient's name or phone number. */
export function expectNoPatientDataInLogs(logs: readonly string[]): void {
  const output = logs.join('\n');
  if (output.includes(SENTINEL_PATIENT_NAME) || output.includes(SENTINEL_PATIENT_PHONE)) {
    throw new Error('Patient data was written to the logs.');
  }
}
