import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { validateBookingForm } from '../src/features/bookings/booking-form';
import { BookingForm } from '../src/features/bookings/components/BookingForm';
import { ApiError } from '../src/lib/api/errors';
import { createMockClient, makeDetail, renderWithClient } from './fixtures';

const VALID = {
  patientName: 'Synthetic Patient',
  patientPhone: '+91 90000 22222',
  pickupLatitude: '17.4375',
  pickupLongitude: '78.4482',
  destinationHospital: 'Synthetic General Hospital',
  priority: 'URGENT' as const,
};

function renderForm() {
  const client = createMockClient();
  const onCreated = vi.fn();
  const onView = vi.fn();
  renderWithClient(<BookingForm onCreated={onCreated} onView={onView} />, client);
  return { client, onCreated, onView, user: userEvent.setup() };
}

async function fillValid(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText('Patient name'), VALID.patientName);
  await user.type(screen.getByLabelText('Patient phone'), VALID.patientPhone);
  await user.type(screen.getByLabelText('Pickup latitude'), VALID.pickupLatitude);
  await user.type(screen.getByLabelText('Pickup longitude'), VALID.pickupLongitude);
  await user.type(screen.getByLabelText('Destination hospital'), VALID.destinationHospital);
  await user.click(screen.getByRole('radio', { name: /urgent/i }));
}

describe('validateBookingForm (shared contract)', () => {
  it('accepts valid values and converts coordinates to numbers', () => {
    const result = validateBookingForm({ ...VALID, patientName: '  Synthetic Patient  ' });
    expect(result).toEqual({
      ok: true,
      request: {
        patientName: 'Synthetic Patient',
        patientPhone: '+91 90000 22222',
        pickupLatitude: 17.4375,
        pickupLongitude: 78.4482,
        destinationHospital: 'Synthetic General Hospital',
        priority: 'URGENT',
      },
    });
  });

  it('reports every invalid field with a specific message', () => {
    const result = validateBookingForm({
      patientName: '   ',
      patientPhone: 'call me',
      pickupLatitude: '91',
      pickupLongitude: 'east',
      destinationHospital: '',
      priority: 'NORMAL',
    });
    expect(result).toEqual({
      ok: false,
      errors: {
        patientName: 'Required',
        patientPhone: 'Must be a phone number',
        pickupLatitude: 'Latitude must be between -90 and 90',
        pickupLongitude: 'Enter a number, for example 17.4375',
        destinationHospital: 'Required',
      },
    });
  });

  it('uses the contract rules for phone digits, lengths and longitude range', () => {
    const result = validateBookingForm({
      ...VALID,
      patientName: 'x'.repeat(101),
      patientPhone: '12-34',
      pickupLongitude: '-180.5',
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.patientName).toBe('Must be at most 100 characters');
      expect(result.errors.patientPhone).toBe('Must contain at least 7 digits');
      expect(result.errors.pickupLongitude).toBe('Longitude must be between -180 and 180');
      expect(result.errors.pickupLatitude).toBeUndefined();
    }
  });
});

describe('BookingForm', () => {
  it('shows field-level messages, marks fields invalid and sends nothing', async () => {
    const { client, user } = renderForm();
    await user.type(screen.getByLabelText('Pickup latitude'), '200');
    await user.click(screen.getByRole('button', { name: 'Create booking' }));

    const name = screen.getByLabelText('Patient name');
    expect(name).toHaveAttribute('aria-invalid', 'true');
    expect(name).toHaveAccessibleDescription('Required');
    expect(name).toHaveFocus();
    expect(screen.getByLabelText('Pickup latitude')).toHaveAccessibleDescription(
      'Latitude must be between -90 and 90',
    );
    expect(screen.getByLabelText('Destination hospital')).toHaveAccessibleDescription('Required');
    expect(client.createBooking).not.toHaveBeenCalled();
  });

  it('clears a field message as soon as the field is edited', async () => {
    const { user } = renderForm();
    await user.click(screen.getByRole('button', { name: 'Create booking' }));
    const name = screen.getByLabelText('Patient name');
    expect(name).toHaveAttribute('aria-invalid', 'true');
    await user.type(name, 'S');
    expect(name).not.toHaveAttribute('aria-invalid');
  });

  it('creates a REQUESTED booking with POST /bookings only, and never dispatches it', async () => {
    const { client, onCreated, onView, user } = renderForm();
    const created = makeDetail({ priority: 'URGENT', status: 'REQUESTED' });
    let resolve!: (value: typeof created) => void;
    client.createBooking.mockReturnValue(
      new Promise((r) => {
        resolve = r;
      }),
    );

    await fillValid(user);
    await user.click(screen.getByRole('button', { name: 'Create booking' }));

    const submitting = screen.getByRole('button', { name: /creating/i });
    expect(submitting).toBeDisabled();
    expect(submitting).toHaveAttribute('aria-busy', 'true');

    resolve(created);
    const success = await screen.findByRole('status');
    expect(success).toHaveTextContent(`Booking #${created.id.slice(0, 8).toUpperCase()} created`);
    expect(success).toHaveTextContent('Status: Requested');

    expect(client.createBooking).toHaveBeenCalledTimes(1);
    expect(client.createBooking).toHaveBeenCalledWith({
      patientName: VALID.patientName,
      patientPhone: VALID.patientPhone,
      pickupLatitude: 17.4375,
      pickupLongitude: 78.4482,
      destinationHospital: VALID.destinationHospital,
      priority: 'URGENT',
    });
    expect(client.assignBooking).not.toHaveBeenCalled();
    expect(client.updateBookingStatus).not.toHaveBeenCalled();
    expect(onCreated).toHaveBeenCalledWith(created);

    // The form is cleared for the next call.
    expect(screen.getByLabelText('Patient name')).toHaveValue('');
    await user.click(within(success).getByRole('button', { name: 'View' }));
    expect(onView).toHaveBeenCalledWith(created.id);
  });

  it('shows API validation errors on the matching fields', async () => {
    const { client, user } = renderForm();
    client.createBooking.mockRejectedValue(
      new ApiError('http', 'HTTP 400', {
        status: 400,
        code: 'VALIDATION_ERROR',
        issues: [{ path: 'body.patientPhone', message: 'Must be a phone number' }],
      }),
    );
    await fillValid(user);
    await user.click(screen.getByRole('button', { name: 'Create booking' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Booking not created');
    expect(screen.getByLabelText('Patient phone')).toHaveAccessibleDescription(
      /Must be a phone number/,
    );
    // The typed values are kept so the dispatcher can correct them.
    expect(screen.getByLabelText('Patient name')).toHaveValue(VALID.patientName);
  });

  it('shows a clear error when the API cannot be reached, and allows another try', async () => {
    const { client, onCreated, user } = renderForm();
    client.createBooking.mockRejectedValueOnce(new ApiError('network', 'down'));
    await fillValid(user);
    await user.click(screen.getByRole('button', { name: 'Create booking' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/cannot reach the dispatch api/i);
    expect(onCreated).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Create booking' })).toBeEnabled();

    await user.click(screen.getByRole('button', { name: 'Create booking' }));
    expect(await screen.findByRole('status')).toHaveTextContent('created');
  });
});
