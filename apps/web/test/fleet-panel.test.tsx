import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { FleetPanel } from '../src/features/ambulances/FleetPanel';
import { makeAmbulance } from './fixtures';

describe('FleetPanel', () => {
  it('lists every ambulance with vehicle, call sign, type, availability and coordinates', () => {
    const fleet = [
      makeAmbulance({
        vehicleNumber: 'TS09BU0002',
        callSign: 'BLS-2',
        type: 'BLS',
        status: 'BUSY',
        latitude: 17.385,
        longitude: 78.4867,
      }),
      makeAmbulance({
        vehicleNumber: 'TS09AV0001',
        callSign: null,
        type: 'ALS',
        status: 'AVAILABLE',
        latitude: 17.4447,
        longitude: 78.4664,
      }),
    ];
    render(<FleetPanel ambulances={fleet} error={null} onRetry={vi.fn()} />);

    const items = within(screen.getByRole('list', { name: 'Ambulances' })).getAllByRole('listitem');
    expect(items).toHaveLength(2);

    // Available vehicles are listed first.
    const [available, busy] = items as [HTMLElement, HTMLElement];
    expect(available).toHaveTextContent('TS09AV0001');
    expect(available).toHaveTextContent('ALS');
    expect(available).toHaveTextContent('No call sign');
    expect(available).toHaveTextContent('17.4447, 78.4664');
    expect(within(available).getByText('Available')).toBeInTheDocument();
    expect(available.className).toContain('border-l-emerald-600');

    expect(busy).toHaveTextContent('TS09BU0002');
    expect(busy).toHaveTextContent('BLS-2');
    expect(busy).toHaveTextContent('BLS');
    expect(busy).toHaveTextContent('17.3850, 78.4867');
    expect(within(busy).getByText('Busy')).toBeInTheDocument();
    expect(busy.className).toContain('border-l-amber-500');

    expect(screen.getByText('1 available')).toBeInTheDocument();
    expect(screen.getByText('1 busy')).toBeInTheDocument();
  });

  it('shows a loading state before the first response', () => {
    render(<FleetPanel ambulances={null} error={null} onRetry={vi.fn()} />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading fleet');
  });

  it('shows an empty state when no ambulances exist', () => {
    render(<FleetPanel ambulances={[]} error={null} onRetry={vi.fn()} />);
    expect(screen.getByText('No ambulances registered')).toBeInTheDocument();
  });

  it('keeps the last fleet on screen when a refresh fails, and offers a retry', async () => {
    const onRetry = vi.fn();
    render(
      <FleetPanel
        ambulances={[makeAmbulance({ vehicleNumber: 'TS09KP0003' })]}
        error="Cannot reach the dispatch API."
        onRetry={onRetry}
      />,
    );
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Fleet could not be refreshed');
    expect(alert).toHaveTextContent('Showing the last fleet status received.');
    expect(screen.getByText('TS09KP0003')).toBeInTheDocument();
    await userEvent.setup().click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
