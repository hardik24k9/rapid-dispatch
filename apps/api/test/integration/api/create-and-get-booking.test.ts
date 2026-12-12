import { apiErrorResponseSchema, bookingDetailResponseSchema } from '@rapid-dispatch/contracts';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import {
  bookingInput,
  createTestApplication,
  expectNoPatientDataInLogs,
  SENTINEL_PATIENT_NAME,
  SENTINEL_PATIENT_PHONE,
} from '../support/api-test-app.js';
import { createTestPool, truncateAllTables } from '../support/test-database.js';

const pool = createTestPool();
const application = createTestApplication();
const { app } = application;

beforeEach(async () => {
  await truncateAllTables(pool);
});

afterAll(async () => {
  await application.close();
  await pool.end();
});

describe('POST /bookings', () => {
  it('creates a REQUESTED booking without an ambulance and records NULL -> REQUESTED', async () => {
    const response = await request(app)
      .post('/bookings')
      .send(bookingInput({ priority: 'CRITICAL' }));

    expect(response.status).toBe(201);
    const { data } = bookingDetailResponseSchema.parse(response.body);
    expect(response.headers['location']).toBe(`/bookings/${data.id}`);
    expect(data).toMatchObject({
      patientName: SENTINEL_PATIENT_NAME,
      priority: 'CRITICAL',
      status: 'REQUESTED',
      ambulance: null,
      assignedAt: null,
      completedAt: null,
      cancelledAt: null,
    });
    expect(data.statusHistory).toHaveLength(1);
    expect(data.statusHistory[0]).toMatchObject({ fromStatus: null, toStatus: 'REQUESTED' });
    expect(data.statusHistory[0]?.changedAt).toBe(data.createdAt);

    const stored = await application.prisma.booking.findUniqueOrThrow({ where: { id: data.id } });
    expect(stored.status).toBe('REQUESTED');
    expect(stored.ambulanceId).toBeNull();
  });

  it('trims text fields before storing them', async () => {
    const response = await request(app)
      .post('/bookings')
      .send(
        bookingInput({
          patientName: '  Synthetic Spaced  ',
          destinationHospital: ' Synthetic Hospital ',
        }),
      )
      .expect(201);
    const { data } = bookingDetailResponseSchema.parse(response.body);
    expect(data.patientName).toBe('Synthetic Spaced');
    expect(data.destinationHospital).toBe('Synthetic Hospital');
  });

  it.each([
    ['a missing patient name', { patientName: undefined }],
    ['an invalid phone number', { patientPhone: 'call me' }],
    ['a latitude out of range', { pickupLatitude: 95 }],
    ['a longitude out of range', { pickupLongitude: -200 }],
    ['an empty destination hospital', { destinationHospital: '  ' }],
    ['an unknown priority', { priority: 'LOW' }],
  ])('rejects %s with 400 and creates nothing', async (_label, override) => {
    const response = await request(app)
      .post('/bookings')
      .send({ ...bookingInput(), ...override });

    expect(response.status).toBe(400);
    const { error } = apiErrorResponseSchema.parse(response.body);
    expect(error.code).toBe('VALIDATION_ERROR');
    expect(await application.prisma.booking.count()).toBe(0);
  });

  it.each([
    ['status', { status: 'ASSIGNED' }],
    ['ambulanceId', { ambulanceId: '7f9c2f61-7a1d-4bb8-9a51-2f5e8f9c1a00' }],
  ])('rejects a body that tries to set %s, so creation never assigns', async (_label, extra) => {
    const response = await request(app)
      .post('/bookings')
      .send({ ...bookingInput(), ...extra });
    expect(response.status).toBe(400);
    expect(await application.prisma.booking.count()).toBe(0);
  });

  it('reports which fields are invalid without echoing submitted values', async () => {
    const response = await request(app)
      .post('/bookings')
      .send({ ...bookingInput(), patientPhone: 'secret-ish value', pickupLatitude: 123 })
      .expect(400);
    const serialized = JSON.stringify(response.body);
    expect(serialized).toContain('body.patientPhone');
    expect(serialized).toContain('body.pickupLatitude');
    expect(serialized).not.toContain('secret-ish value');
  });

  it('never writes patient details to the logs', async () => {
    await request(app).post('/bookings').send(bookingInput()).expect(201);
    await request(app)
      .post('/bookings')
      .send({ ...bookingInput(), pickupLatitude: 500 })
      .expect(400);
    expect(application.logs.length).toBeGreaterThan(0);
    expectNoPatientDataInLogs(application.logs);
  });
});

describe('GET /bookings/:id', () => {
  it('returns the booking with its status history', async () => {
    const created = await request(app).post('/bookings').send(bookingInput()).expect(201);
    const id = bookingDetailResponseSchema.parse(created.body).data.id;

    const response = await request(app).get(`/bookings/${id}`).expect(200);
    const { data } = bookingDetailResponseSchema.parse(response.body);
    expect(data.id).toBe(id);
    expect(data.ambulance).toBeNull();
    expect(data.statusHistory.map((entry) => [entry.fromStatus, entry.toStatus])).toEqual([
      [null, 'REQUESTED'],
    ]);
  });

  it('never logs patient details placed in the URL', async () => {
    await request(app)
      .get(`/bookings/${encodeURIComponent(SENTINEL_PATIENT_NAME)}`)
      .expect(400);
    await request(app)
      .get(`/bookings?patientPhone=${encodeURIComponent(SENTINEL_PATIENT_PHONE)}`)
      .expect(400);
    await request(app)
      .patch(`/bookings/${encodeURIComponent(SENTINEL_PATIENT_PHONE)}/status`)
      .send({ status: 'CANCELLED' })
      .expect(400);
    expect(application.logs.length).toBeGreaterThan(0);
    expectNoPatientDataInLogs(application.logs);
    expect(application.logs.join('\n')).not.toContain(encodeURIComponent(SENTINEL_PATIENT_NAME));
  });

  it('returns 404 BOOKING_NOT_FOUND for an unknown id', async () => {
    const response = await request(app)
      .get('/bookings/7f9c2f61-7a1d-4bb8-9a51-2f5e8f9c1a00')
      .expect(404);
    expect(apiErrorResponseSchema.parse(response.body).error.code).toBe('BOOKING_NOT_FOUND');
  });

  it('returns 400 for an id that is not a UUID', async () => {
    const response = await request(app).get('/bookings/123').expect(400);
    const { error } = apiErrorResponseSchema.parse(response.body);
    expect(error.code).toBe('VALIDATION_ERROR');
    expect(JSON.stringify(error.details)).toContain('params.id');
  });
});
