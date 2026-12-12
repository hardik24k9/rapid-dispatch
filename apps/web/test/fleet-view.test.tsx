import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import type { AmbulanceResponse, BookingResponse } from '@rapid-dispatch/contracts';

import {
  DEFAULT_FLEET_FILTERS,
  filterFleet,
  type FleetFilters,
} from '../src/features/ambulances/fleet';
import { FleetView } from '../src/features/ambulances/FleetView';
import { makeAmbulance, makeBooking, must } from './fixtures';

const FLEET = [
  makeAmbulance({
    vehicleNumber: 'TS09AV0001',
    callSign: 'ALS-1',
    type: 'ALS',
    status: 'AVAILABLE',
    latitude: 17.4447,
    longitude: 78.4664,
  }),
  makeAmbulance({
    vehicleNumber: 'TS09AV0002',
    callSign: 'BLS-2',
    type: 'BLS',
    status: 'AVAILABLE',
  }),
  makeAmbulance({ vehicleNumber: 'TS09BU0003', callSign: 'ALS-3', type: 'ALS', status: 'BUSY' }),
  makeAmbulance({
    vehicleNumber: 'TS09BU0004',
    callSign: null,
    type: 'BLS',
    status: 'BUSY',
    latitude: 17.385,
    longitude: 78.4867,
  }),
];

function Harness({
  ambulances = FLEET,
  initial = DEFAULT_FLEET_FILTERS,
  assignments = null,
  error = null,
  onRetry = vi.fn(),
  onOpenBooking = vi.fn(),
}: {
  ambulances?: readonly AmbulanceResponse[] | null;
  initial?: FleetFilters;
  assignments?: ReadonlyMap<string, BookingResponse> | null;
  error?: string | null;
  onRetry?: () => void;
  onOpenBooking?: (id: string, trigger: HTMLElement) => void;
}) {
  const [filters, setFilters] = useState(initial);
  return (
    <FleetView
      ambulances={ambulances}
      error={error}
      onRetry={onRetry}
      filters={filters}
      onFiltersChange={setFilters}
      assignments={assignments}
      onOpenBooking={onOpenBooking}
    />
  );
}

function shownVehicles(): string[] {
  const list = screen.queryByRole('list', { name: 'Ambulances' });
  if (list === null) {
    return [];
  }
  return within(list)
    .getAllByRole('listitem')
    .map((item) => must(item.textContent).match(/TS09[A-Z]{2}\d{4}/)?.[0] ?? '');
}

describe('Fleet view', () => {
  it('summarises the fleet and lists every vehicle, available first, with its details', () => {
    render(<Harness />);
    const stat = (label: string) => must(screen.getByText(label, { selector: 'dt' }).parentElement);
    expect(within(stat('Total ambulances')).getByText('4')).toBeInTheDocument();
    expect(within(stat('Available')).getByText('2')).toBeInTheDocument();
    expect(within(stat('Busy')).getByText('2')).toBeInTheDocument();

    expect(shownVehicles()).toEqual(['TS09AV0001', 'TS09AV0002', 'TS09BU0003', 'TS09BU0004']);
    const items = within(screen.getByRole('list', { name: 'Ambulances' })).getAllByRole('listitem');
    const [first, , , last] = items as [HTMLElement, HTMLElement, HTMLElement, HTMLElement];
    expect(first).toHaveTextContent('ALS-1');
    expect(first).toHaveTextContent('17.4447, 78.4664');
    expect(within(first).getByText('Available')).toBeInTheDocument();
    expect(first.className).toContain('border-l-emerald-600');
    expect(last).toHaveTextContent('No call sign');
    expect(last).toHaveTextContent('17.3850, 78.4867');
    expect(within(last).getByText('Busy')).toBeInTheDocument();
    expect(last.className).toContain('border-l-amber-500');
  });

  it('searches by registration and by call sign, ignoring case and spaces', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const search = screen.getByRole('searchbox', { name: 'Search vehicles' });
    await user.type(search, 'bu 0003');
    expect(shownVehicles()).toEqual(['TS09BU0003']);
    await user.clear(search);
    await user.type(search, 'bls-2');
    expect(shownVehicles()).toEqual(['TS09AV0002']);
    expect(screen.getByText('Showing 1 of 4 ambulances')).toBeInTheDocument();
  });

  it('filters by type and availability, combines them with search, and resets to all', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const type = screen.getByRole('group', { name: 'Ambulance type' });
    const availability = screen.getByRole('group', { name: 'Availability' });

    await user.click(within(type).getByRole('radio', { name: 'ALS' }));
    expect(shownVehicles()).toEqual(['TS09AV0001', 'TS09BU0003']);
    await user.click(within(availability).getByRole('radio', { name: 'Busy' }));
    expect(shownVehicles()).toEqual(['TS09BU0003']);
    await user.click(within(type).getByRole('radio', { name: 'BLS' }));
    expect(shownVehicles()).toEqual(['TS09BU0004']);
    await user.type(screen.getByRole('searchbox', { name: 'Search vehicles' }), 'AV');
    expect(shownVehicles()).toEqual([]);

    // Empty result: explained, with a way back.
    expect(screen.getByText('No ambulances match')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show all ambulances' }));
    expect(shownVehicles()).toHaveLength(4);
    expect(within(type).getByRole('radio', { name: 'All types' })).toBeChecked();
    expect(within(availability).getByRole('radio', { name: 'All' })).toBeChecked();
    expect(screen.getByRole('searchbox', { name: 'Search vehicles' })).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Show all' })).toBeDisabled();
  });

  it('opens with a preset filter, such as Available from the dispatch KPI', () => {
    render(<Harness initial={{ ...DEFAULT_FLEET_FILTERS, availability: 'AVAILABLE' }} />);
    expect(
      within(screen.getByRole('group', { name: 'Availability' })).getByRole('radio', {
        name: 'Available',
      }),
    ).toBeChecked();
    expect(shownVehicles()).toEqual(['TS09AV0001', 'TS09AV0002']);
  });

  it('shows which booking a busy ambulance is on and opens it', async () => {
    const busy = must(FLEET[2]);
    const booking = makeBooking({
      priority: 'CRITICAL',
      status: 'EN_ROUTE',
      ambulance: {
        id: busy.id,
        vehicleNumber: busy.vehicleNumber,
        callSign: busy.callSign,
        type: busy.type,
      },
    });
    const onOpenBooking = vi.fn();
    render(<Harness assignments={new Map([[busy.id, booking]])} onOpenBooking={onOpenBooking} />);
    const link = screen.getByRole('button', {
      name: new RegExp(`Booking #${booking.id.slice(0, 8)}.*Critical.*En route`, 'i'),
    });
    await userEvent.setup().click(link);
    expect(onOpenBooking).toHaveBeenCalledWith(booking.id, link);
    // A busy vehicle without known booking context still says it is busy.
    expect(screen.getByText('On an active booking')).toBeInTheDocument();
    expect(screen.getAllByText('Ready for dispatch')).toHaveLength(2);
  });

  it('renders a long fleet (more than the 12 seeded vehicles)', () => {
    const many = Array.from({ length: 40 }, (_, index) =>
      makeAmbulance({
        vehicleNumber: `TS09LL${String(index).padStart(4, '0')}`,
        status: index % 3 === 0 ? 'BUSY' : 'AVAILABLE',
      }),
    );
    render(<Harness ambulances={many} />);
    expect(shownVehicles()).toHaveLength(40);
    expect(screen.getByText('40 ambulances')).toBeInTheDocument();
  });

  it('shows loading, empty and error states', async () => {
    const { rerender } = render(<Harness ambulances={null} />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading fleet');

    rerender(<Harness ambulances={[]} />);
    expect(screen.getByText('No ambulances registered')).toBeInTheDocument();

    const onRetry = vi.fn();
    rerender(<Harness error="Cannot reach the dispatch API." onRetry={onRetry} />);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Fleet could not be refreshed');
    expect(alert).toHaveTextContent('Showing the last fleet status received.');
    await userEvent.setup().click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe('filterFleet', () => {
  it('requires every active filter to match', () => {
    expect(filterFleet(FLEET, { query: 'ts09', type: 'BLS', availability: 'AVAILABLE' })).toEqual([
      FLEET[1],
    ]);
    expect(filterFleet(FLEET, DEFAULT_FLEET_FILTERS)).toHaveLength(4);
  });
});
