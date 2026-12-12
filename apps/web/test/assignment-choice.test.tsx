import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { assignmentOptions } from '../src/features/ambulances/fleet';
import { BookingDetailsPanel } from '../src/features/bookings/components/BookingDetailsPanel';
import {
  conflict,
  createMockClient,
  makeAmbulance,
  makeDetail,
  renderWithClient,
} from './fixtures';

const PICKUP = { pickupLatitude: 17.4375, pickupLongitude: 78.4482 };
const nearBls = makeAmbulance({
  vehicleNumber: 'TS09CH0001',
  type: 'BLS',
  status: 'AVAILABLE',
  latitude: 17.438,
  longitude: 78.449,
});
const farAls = makeAmbulance({
  vehicleNumber: 'TS09CH0002',
  type: 'ALS',
  status: 'AVAILABLE',
  latitude: 17.5,
  longitude: 78.5,
});
const busyAls = makeAmbulance({
  vehicleNumber: 'TS09CH0003',
  type: 'ALS',
  status: 'BUSY',
  latitude: 17.4375,
  longitude: 78.4482,
});

describe('assignmentOptions', () => {
  it('lists available vehicles nearest first and applies the ALS rule for critical bookings', () => {
    const critical = assignmentOptions([nearBls, farAls, busyAls], {
      priority: 'CRITICAL',
      ...PICKUP,
    });
    expect(critical.map((option) => option.ambulance.vehicleNumber)).toEqual([
      'TS09CH0002',
      'TS09CH0001',
    ]);
    expect(critical[0]?.unavailableReason).toBeNull();
    expect(critical[1]?.unavailableReason).toMatch(/ALS/);

    const urgent = assignmentOptions([nearBls, farAls, busyAls], { priority: 'URGENT', ...PICKUP });
    expect(urgent.map((option) => option.ambulance.vehicleNumber)).toEqual([
      'TS09CH0001',
      'TS09CH0002',
    ]);
    expect(urgent.every((option) => option.unavailableReason === null)).toBe(true);
    expect(urgent[0]?.distanceKm).toBeLessThan(urgent[1]?.distanceKm ?? 0);
  });

  it('allows BLS for a critical booking when no ALS is available', () => {
    const options = assignmentOptions([nearBls, busyAls], { priority: 'CRITICAL', ...PICKUP });
    expect(options).toHaveLength(1);
    expect(options[0]?.unavailableReason).toBeNull();
  });
});

describe('choosing an ambulance in the booking details', () => {
  function renderRequested(priority: 'CRITICAL' | 'NORMAL') {
    const detail = makeDetail({ status: 'REQUESTED', priority, ...PICKUP });
    const client = createMockClient();
    client.getBooking.mockResolvedValue(detail);
    renderWithClient(
      <BookingDetailsPanel
        bookingId={detail.id}
        onClose={vi.fn()}
        onChanged={vi.fn()}
        ambulances={[nearBls, farAls, busyAls]}
      />,
      client,
    );
    return { client, detail, user: userEvent.setup() };
  }

  it('shows eligible ambulances inside the booking and assigns the chosen one', async () => {
    const { client, detail, user } = renderRequested('NORMAL');
    client.assignBooking.mockResolvedValue({
      ...detail,
      status: 'ASSIGNED',
      ambulance: {
        id: farAls.id,
        vehicleNumber: farAls.vehicleNumber,
        callSign: farAls.callSign,
        type: 'ALS',
      },
      assignedAt: '2026-12-12T09:05:00.000Z',
      updatedAt: '2026-12-12T09:05:00.000Z',
    });
    await user.click(await screen.findByText(/Choose an ambulance/));
    const list = screen.getByRole('list', { name: 'Available ambulances' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2); // busy vehicle not offered
    expect(list).toHaveTextContent(/TS09CH0001.*km/);

    await user.click(screen.getByRole('button', { name: 'Assign TS09CH0002' }));
    expect(client.assignBooking).toHaveBeenCalledWith(detail.id, farAls.id);
    expect(await screen.findByText(/Assigned TS09CH0002 \(ALS\)/)).toBeInTheDocument();
  });

  it('does not let a dispatcher choose BLS for a critical booking while an ALS is available', async () => {
    const { user } = renderRequested('CRITICAL');
    await user.click(await screen.findByText(/Choose an ambulance/));
    expect(screen.getByText(/1 eligible/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Assign TS09CH0001' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Assign TS09CH0002' })).toBeEnabled();
    expect(screen.getByText(/Critical bookings need an ALS ambulance/)).toBeInTheDocument();
  });

  it('explains a refusal from the API and keeps the booking assignable', async () => {
    const { client, user } = renderRequested('NORMAL');
    client.assignBooking.mockRejectedValue(conflict('AMBULANCE_NOT_AVAILABLE'));
    await user.click(await screen.findByText(/Choose an ambulance/));
    await user.click(screen.getByRole('button', { name: 'Assign TS09CH0001' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/no longer available/i);
    expect(screen.getByRole('button', { name: 'Assign nearest ambulance' })).toBeEnabled();
  });
});
