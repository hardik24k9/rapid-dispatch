import { BOOKING_STATUSES, type BookingStatus } from '@rapid-dispatch/contracts';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { getBookingActions } from '../src/features/bookings/booking-actions';
import { BookingActions } from '../src/features/bookings/components/BookingActions';

function renderActions(status: BookingStatus) {
  const onAssign = vi.fn();
  const onStatusChange = vi.fn();
  render(
    <BookingActions
      status={status}
      pending={null}
      onAssign={onAssign}
      onStatusChange={onStatusChange}
    />,
  );
  return { onAssign, onStatusChange, user: userEvent.setup() };
}

function buttonNames(): string[] {
  return screen.queryAllByRole('button').map((button) => button.textContent);
}

const EXPECTED: Record<BookingStatus, string[]> = {
  REQUESTED: ['Assign nearest ambulance', 'Cancel booking'],
  ASSIGNED: ['Mark en route', 'Cancel booking'],
  EN_ROUTE: ['Arrived at pickup', 'Cancel booking'],
  AT_PICKUP: ['Transporting to hospital', 'Cancel booking'],
  TO_HOSPITAL: ['Complete booking'],
  COMPLETED: [],
  CANCELLED: [],
};

describe('getBookingActions (from the shared transition map)', () => {
  it('offers assignment only for REQUESTED bookings', () => {
    for (const status of BOOKING_STATUSES) {
      expect(getBookingActions(status).canAssign).toBe(status === 'REQUESTED');
    }
  });

  it('offers exactly the allowed status changes for each lifecycle state', () => {
    expect(getBookingActions('REQUESTED').statusTargets).toEqual(['CANCELLED']);
    expect(getBookingActions('ASSIGNED').statusTargets).toEqual(['EN_ROUTE', 'CANCELLED']);
    expect(getBookingActions('EN_ROUTE').statusTargets).toEqual(['AT_PICKUP', 'CANCELLED']);
    expect(getBookingActions('AT_PICKUP').statusTargets).toEqual(['TO_HOSPITAL', 'CANCELLED']);
    expect(getBookingActions('TO_HOSPITAL').statusTargets).toEqual(['COMPLETED']);
    expect(getBookingActions('COMPLETED')).toEqual({
      canAssign: false,
      statusTargets: [],
      isTerminal: true,
    });
    expect(getBookingActions('CANCELLED')).toEqual({
      canAssign: false,
      statusTargets: [],
      isTerminal: true,
    });
  });
});

describe('BookingActions', () => {
  it.each(BOOKING_STATUSES)('shows only the valid actions for %s', (status) => {
    renderActions(status);
    expect(buttonNames()).toEqual(EXPECTED[status]);
  });

  it('shows an Assign action for a REQUESTED booking and calls automatic assignment', async () => {
    const { onAssign, onStatusChange, user } = renderActions('REQUESTED');
    await user.click(screen.getByRole('button', { name: 'Assign nearest ambulance' }));
    expect(onAssign).toHaveBeenCalledTimes(1);
    expect(onStatusChange).not.toHaveBeenCalled();
  });

  it.each([
    ['ASSIGNED', 'Mark en route', 'EN_ROUTE'],
    ['EN_ROUTE', 'Arrived at pickup', 'AT_PICKUP'],
    ['AT_PICKUP', 'Transporting to hospital', 'TO_HOSPITAL'],
    ['TO_HOSPITAL', 'Complete booking', 'COMPLETED'],
  ] as const)('from %s, "%s" requests %s', async (status, label, target) => {
    const { onStatusChange, user } = renderActions(status);
    await user.click(screen.getByRole('button', { name: label }));
    expect(onStatusChange).toHaveBeenCalledWith(target);
  });

  it('asks for confirmation in a dialog before cancelling', async () => {
    const { onStatusChange, user } = renderActions('EN_ROUTE');
    const cancel = screen.getByRole('button', { name: 'Cancel booking' });
    await user.click(cancel);
    expect(onStatusChange).not.toHaveBeenCalled();

    const dialog = screen.getByRole('alertdialog', { name: 'Cancel this booking?' });
    expect(within(dialog).getByRole('button', { name: 'Keep booking' })).toHaveFocus();
    await user.click(within(dialog).getByRole('button', { name: 'Keep booking' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Cancel booking' }));
    await user.click(screen.getByRole('button', { name: 'Confirm cancellation' }));
    expect(onStatusChange).toHaveBeenCalledWith('CANCELLED');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it.each(['COMPLETED', 'CANCELLED'] as const)('offers no actions for a %s booking', (status) => {
    renderActions(status);
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(screen.getByText(/no further actions are available/i)).toBeInTheDocument();
  });

  it('disables every action while one is in progress', () => {
    render(
      <BookingActions
        status="ASSIGNED"
        pending="EN_ROUTE"
        onAssign={vi.fn()}
        onStatusChange={vi.fn()}
      />,
    );
    for (const button of screen.getAllByRole('button')) {
      expect(button).toBeDisabled();
    }
    expect(screen.getByRole('button', { name: 'Mark en route' })).toHaveAttribute(
      'aria-busy',
      'true',
    );
  });
});
