import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { App } from '../src/app/App';
import { createMockClient, must, networkError, renderWithClient } from './fixtures';

function tile(label: string): HTMLElement {
  return must(screen.getByText(label, { selector: 'dt' }).parentElement);
}

const COUNT_TILES = ['Active bookings', 'Awaiting assignment', 'Critical'];

describe('KPI count refresh errors', () => {
  it('says the counts are unavailable when they have never loaded, instead of showing zero', async () => {
    const client = createMockClient();
    client.countBookings.mockRejectedValue(networkError());
    renderWithClient(<App />, client);
    await screen.findByText('No active bookings');

    const warning = await screen.findByText('Booking counts unavailable');
    expect(warning.closest('[aria-live]')).not.toBeNull();
    expect(warning.closest('[role="status"]')).toHaveTextContent(/cannot reach the dispatch api/i);
    for (const label of COUNT_TILES) {
      expect(tile(label)).toHaveTextContent('—');
      expect(tile(label)).toHaveTextContent('Unavailable');
      expect(within(tile(label)).queryByText('0')).toBeNull();
    }
    // The navbar does not claim a healthy update.
    expect(screen.getByText(/^Last update /)).toBeInTheDocument();
  });

  it('keeps the last good counts but marks them as not refreshed after a later failure, then recovers', async () => {
    const client = createMockClient();
    client.countBookings.mockResolvedValue(7);
    renderWithClient(<App />, client);
    await waitFor(() => {
      expect(within(tile('Active bookings')).getByText('7')).toBeInTheDocument();
    });
    expect(screen.getByText(/^Updated /)).toBeInTheDocument();
    expect(screen.queryByText(/Booking counts/)).toBeNull();

    const user = userEvent.setup();
    client.countBookings.mockRejectedValue(networkError());
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    const warning = await screen.findByText('Booking counts may be out of date');
    expect(warning.closest('[role="status"]')).toHaveTextContent(
      /Showing the last known values, from/,
    );
    for (const label of COUNT_TILES) {
      expect(within(tile(label)).getByText('7')).toBeInTheDocument();
      expect(tile(label)).toHaveTextContent('Last known value');
    }
    expect(screen.getByText(/^Last update /)).toBeInTheDocument();

    // Recovery clears every stale marker.
    client.countBookings.mockResolvedValue(8);
    await user.click(
      within(must(warning.closest('[role="status"]'))).getByRole('button', { name: 'Retry' }),
    );
    await waitFor(() => {
      expect(screen.queryByText(/Booking counts/)).toBeNull();
    });
    for (const label of COUNT_TILES) {
      await waitFor(() => {
        expect(within(tile(label)).getByText('8')).toBeInTheDocument();
      });
      expect(tile(label)).not.toHaveTextContent('Last known value');
    }
    expect(screen.getByText(/^Updated /)).toBeInTheDocument();
  });
});
