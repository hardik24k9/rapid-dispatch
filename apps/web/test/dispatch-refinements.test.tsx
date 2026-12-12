import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { App } from '../src/app/App';
import { DEFAULT_BOARD_FILTERS } from '../src/app/use-dashboard-data';
import { BookingBoard } from '../src/features/bookings/components/BookingBoard';
import { BookingDetailsPanel } from '../src/features/bookings/components/BookingDetailsPanel';
import {
  createMockClient,
  listResponse,
  makeAmbulance,
  makeBooking,
  makeDetail,
  must,
  renderWithClient,
} from './fixtures';

function kpi(name: RegExp): HTMLElement {
  return screen.getByRole('button', { name });
}

describe('KPI shortcuts', () => {
  it('filter the board on the server and can go back to the previous view', async () => {
    const client = createMockClient();
    client.listBookings.mockResolvedValue(
      listResponse([makeBooking({ patientName: 'Synthetic K' })]),
    );
    client.countBookings.mockResolvedValue(3);
    renderWithClient(<App />, client);
    await screen.findByText('Synthetic K');
    const user = userEvent.setup();

    // Start somewhere other than the default: the Completed tab, Urgent only.
    await user.click(screen.getByRole('radio', { name: 'Completed' }));
    await user.click(
      within(screen.getByRole('group', { name: 'Filter by priority' })).getByRole('radio', {
        name: 'Urgent',
      }),
    );
    await screen.findByText('Synthetic K');

    await user.click(kpi(/Show unassigned: Awaiting assignment/));
    expect(client.listBookings).toHaveBeenLastCalledWith(
      { limit: 100, status: 'REQUESTED' },
      expect.any(AbortSignal),
    );
    expect(kpi(/Show unassigned/)).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('radio', { name: 'Active' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Unassigned only' })).toBeChecked();

    await user.click(kpi(/Show critical: Critical/));
    expect(client.listBookings).toHaveBeenLastCalledWith(
      { limit: 100, priority: 'CRITICAL' },
      expect.any(AbortSignal),
    );
    expect(kpi(/Show critical/)).toHaveAttribute('aria-pressed', 'true');
    expect(kpi(/Show unassigned/)).toHaveAttribute('aria-pressed', 'false');

    await user.click(kpi(/Show all: Active bookings/));
    expect(client.listBookings).toHaveBeenLastCalledWith({ limit: 100 }, expect.any(AbortSignal));

    // Back returns to the view before the most recent shortcut.
    await user.click(screen.getByRole('button', { name: /Back to previous view/ }));
    expect(client.listBookings).toHaveBeenLastCalledWith(
      { limit: 100, priority: 'CRITICAL' },
      expect.any(AbortSignal),
    );
    expect(screen.queryByRole('button', { name: /Back to previous view/ })).toBeNull();
  });
});

describe('booking board filters', () => {
  it('adds compact priority and unassigned filters next to the status tabs', async () => {
    const client = createMockClient();
    renderWithClient(<App />, client);
    await screen.findByText('No active bookings');
    const user = userEvent.setup();

    await user.click(
      within(screen.getByRole('group', { name: 'Filter by priority' })).getByRole('radio', {
        name: 'Critical',
      }),
    );
    expect(client.listBookings).toHaveBeenLastCalledWith(
      { limit: 100, priority: 'CRITICAL' },
      expect.any(AbortSignal),
    );
    await user.click(screen.getByRole('checkbox', { name: 'Unassigned only' }));
    expect(client.listBookings).toHaveBeenLastCalledWith(
      { limit: 100, status: 'REQUESTED', priority: 'CRITICAL' },
      expect.any(AbortSignal),
    );
    // Nothing matches: say so and offer a way back.
    expect(await screen.findByText('No bookings match these filters')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(client.listBookings).toHaveBeenLastCalledWith({ limit: 100 }, expect.any(AbortSignal));

    // "Unassigned only" applies to active bookings, so other tabs do not show it.
    await user.click(screen.getByRole('radio', { name: 'Cancelled' }));
    expect(screen.queryByRole('checkbox', { name: 'Unassigned only' })).toBeNull();
  });
});

describe('live board updates', () => {
  function renderBoard(
    bookings: ReturnType<typeof makeBooking>[] | null,
    selectedId: string | null = null,
  ) {
    return render(
      <BookingBoard
        bookings={bookings}
        total={bookings?.length ?? null}
        filters={DEFAULT_BOARD_FILTERS}
        onFiltersChange={vi.fn()}
        selectedId={selectedId}
        onSelect={vi.fn()}
        error={null}
        onRetry={vi.fn()}
        now={null}
      />,
    );
  }

  function changedRows(): string[] {
    return [...document.querySelectorAll('[data-changed]')].map(
      (marker) => must(marker.closest('button')).textContent.match(/Synthetic \w+/)?.[0] ?? '',
    );
  }

  it('briefly highlights new and updated bookings, but nothing on the first load', () => {
    const a = makeBooking({ patientName: 'Synthetic A', updatedAt: '2026-12-12T09:00:00.000Z' });
    const b = makeBooking({ patientName: 'Synthetic B', updatedAt: '2026-12-12T09:00:00.000Z' });
    const { rerender } = renderBoard([a, b]);
    expect(changedRows()).toEqual([]);

    const bUpdated = { ...b, status: 'ASSIGNED' as const, updatedAt: '2026-12-12T09:05:00.000Z' };
    const c = makeBooking({ patientName: 'Synthetic C' });
    rerender(
      <BookingBoard
        bookings={[a, bUpdated, c]}
        total={3}
        filters={DEFAULT_BOARD_FILTERS}
        onFiltersChange={vi.fn()}
        selectedId={null}
        onSelect={vi.fn()}
        error={null}
        onRetry={vi.fn()}
        now={null}
      />,
    );
    expect(changedRows().sort()).toEqual(['Synthetic B', 'Synthetic C']);

    // The next refresh without changes clears the highlight (no repeated flashing).
    rerender(
      <BookingBoard
        bookings={[a, bUpdated, c].map((booking) => ({ ...booking }))}
        total={3}
        filters={DEFAULT_BOARD_FILTERS}
        onFiltersChange={vi.fn()}
        selectedId={null}
        onSelect={vi.fn()}
        error={null}
        onRetry={vi.fn()}
        now={null}
      />,
    );
    expect(changedRows()).toEqual([]);
  });

  it('keeps the selected booking marked across refreshes', async () => {
    const client = createMockClient();
    const booking = makeBooking({ patientName: 'Synthetic Selected' });
    client.listBookings.mockResolvedValue(listResponse([booking]));
    client.getBooking.mockResolvedValue(makeDetail({ ...booking }));
    renderWithClient(<App />, client);
    const row = must((await screen.findByText('Synthetic Selected')).closest('button'));
    await userEvent.setup().click(row);
    expect(row).toHaveAttribute('aria-current', 'true');

    client.listBookings.mockResolvedValue(listResponse([{ ...booking }]));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const list = screen.getByRole('list', { name: 'Bookings, most urgent first' });
    const sameRow = must(within(list).getByText('Synthetic Selected').closest('button'));
    expect(sameRow).toHaveAttribute('aria-current', 'true');
  });
});

describe('cancellation dialog in the booking details', () => {
  it('shows the booking it would cancel, and Escape closes only the confirmation', async () => {
    const ambulance = makeAmbulance({ vehicleNumber: 'TS09CX0001', type: 'ALS' });
    const detail = makeDetail({
      status: 'EN_ROUTE',
      priority: 'CRITICAL',
      patientName: 'Synthetic Cancel',
      destinationHospital: 'Synthetic Cancel Hospital',
      ambulance: { id: ambulance.id, vehicleNumber: 'TS09CX0001', callSign: null, type: 'ALS' },
    });
    const client = createMockClient();
    client.getBooking.mockResolvedValue(detail);
    const onClose = vi.fn();
    renderWithClient(
      <BookingDetailsPanel bookingId={detail.id} onClose={onClose} onChanged={vi.fn()} />,
      client,
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Cancel booking' }));

    const confirm = screen.getByRole('alertdialog', {
      name: `Cancel booking #${detail.id.slice(0, 8).toUpperCase()}?`,
    });
    expect(confirm).toHaveTextContent('Synthetic Cancel');
    expect(confirm).toHaveTextContent('Critical');
    expect(confirm).toHaveTextContent('En route');
    expect(confirm).toHaveTextContent('Synthetic Cancel Hospital');
    expect(confirm).toHaveTextContent('TS09CX0001 (ALS) (will be released)');
    expect(confirm).toHaveAccessibleDescription(/This cannot be undone/);

    // Focus stays inside the confirmation.
    await user.tab();
    expect(within(confirm).getByRole('button', { name: 'Confirm cancellation' })).toHaveFocus();
    await user.tab();
    expect(within(confirm).getByRole('button', { name: 'Keep booking' })).toHaveFocus();

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Cancel booking' })).toHaveFocus();
    });
    expect(client.updateBookingStatus).not.toHaveBeenCalled();
  });

  it('puts the ambulance choice in the scrolling details, below the fixed actions', async () => {
    const detail = makeDetail({ status: 'REQUESTED' });
    const client = createMockClient();
    client.getBooking.mockResolvedValue(detail);
    renderWithClient(
      <BookingDetailsPanel
        bookingId={detail.id}
        onClose={vi.fn()}
        onChanged={vi.fn()}
        ambulances={[makeAmbulance({ status: 'AVAILABLE' })]}
      />,
      client,
    );
    const scrolling = await screen.findByRole('region', { name: 'Booking information' });
    expect(
      within(scrolling).getByRole('region', { name: 'Choose an ambulance' }),
    ).toBeInTheDocument();
    const header = screen.getByRole('banner');
    expect(
      within(header).getByRole('button', { name: 'Assign nearest ambulance' }),
    ).toBeInTheDocument();
    // Exactly one scrolling area in the drawer.
    const dialog = screen.getByRole('dialog');
    expect(dialog.querySelectorAll('.overflow-y-auto')).toHaveLength(1);
  });
});

describe('selected row', () => {
  it('stays marked after the details close, so the dispatcher keeps their place', async () => {
    const client = createMockClient();
    const booking = makeBooking({ patientName: 'Synthetic Marked' });
    client.listBookings.mockResolvedValue(listResponse([booking]));
    client.getBooking.mockResolvedValue(makeDetail({ ...booking }));
    renderWithClient(<App />, client);
    const user = userEvent.setup();
    const row = must((await screen.findByText('Synthetic Marked')).closest('button'));
    await user.click(row);
    await screen.findByRole('dialog');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(row).toHaveAttribute('aria-current', 'true');
    expect(row).toHaveFocus();
  });
});
