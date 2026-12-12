import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { BookingDetailsPanel } from '../src/features/bookings/components/BookingDetailsPanel';
import { ApiError } from '../src/lib/api/errors';
import {
  conflict,
  createMockClient,
  historyEntry,
  makeAmbulance,
  makeDetail,
  networkError,
  renderWithClient,
} from './fixtures';

const ambulance = makeAmbulance({ vehicleNumber: 'TS09DM0007', callSign: 'ALS-7', type: 'ALS' });
const summary = {
  id: ambulance.id,
  vehicleNumber: 'TS09DM0007',
  callSign: 'ALS-7',
  type: 'ALS' as const,
};

function renderPanel(detail = makeDetail()) {
  const client = createMockClient();
  client.getBooking.mockResolvedValue(detail);
  const onClose = vi.fn();
  const onChanged = vi.fn();
  renderWithClient(
    <BookingDetailsPanel bookingId={detail.id} onClose={onClose} onChanged={onChanged} />,
    client,
  );
  return { client, onClose, onChanged, detail, user: userEvent.setup() };
}

describe('BookingDetailsPanel', () => {
  it('loads the booking with GET /bookings/:id and shows its information and ambulance', async () => {
    const detail = makeDetail({
      priority: 'CRITICAL',
      status: 'EN_ROUTE',
      patientName: 'Synthetic Patient Two',
      patientPhone: '+91 90000 33333',
      destinationHospital: 'Synthetic Heart Institute',
      ambulance: summary,
      assignedAt: '2026-12-12T09:02:00.000Z',
    });
    const { client } = renderPanel(detail);

    const dialog = screen.getByRole('dialog', {
      name: `Booking #${detail.id.slice(0, 8).toUpperCase()}`,
    });
    expect(await within(dialog).findByText('Synthetic Patient Two')).toBeInTheDocument();
    expect(client.getBooking).toHaveBeenCalledWith(detail.id, expect.any(AbortSignal));
    expect(dialog).toHaveTextContent('+91 90000 33333');
    expect(dialog).toHaveTextContent('Synthetic Heart Institute');
    expect(dialog).toHaveTextContent('17.4375, 78.4482');
    const ambulanceSection = within(dialog).getByRole('region', { name: 'Assigned ambulance' });
    expect(ambulanceSection).toHaveTextContent('TS09DM0007');
    expect(ambulanceSection).toHaveTextContent('ALS-7');
    expect(ambulanceSection).toHaveTextContent('ALS');
    expect(within(dialog).getAllByText('En route').length).toBeGreaterThan(0);
  });

  it('renders the full status history in order, with a timestamp for every transition', async () => {
    const history = [
      historyEntry(null, 'REQUESTED', '2026-12-12T09:00:00.000Z'),
      historyEntry('REQUESTED', 'ASSIGNED', '2026-12-12T09:01:00.000Z'),
      historyEntry('ASSIGNED', 'EN_ROUTE', '2026-12-12T09:03:00.000Z'),
      historyEntry('EN_ROUTE', 'AT_PICKUP', '2026-12-12T09:15:00.000Z'),
      historyEntry('AT_PICKUP', 'TO_HOSPITAL', '2026-12-12T09:20:00.000Z'),
      historyEntry('TO_HOSPITAL', 'COMPLETED', '2026-12-12T09:45:00.000Z'),
    ];
    renderPanel(
      makeDetail({
        status: 'COMPLETED',
        ambulance: summary,
        assignedAt: '2026-12-12T09:01:00.000Z',
        completedAt: '2026-12-12T09:45:00.000Z',
        statusHistory: history,
      }),
    );

    const list = await screen.findByRole('list', { name: 'Status history' });
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(6);
    expect(items[0]).toHaveTextContent('Created as');
    expect(items[0]).toHaveTextContent('Requested');
    const transitions: [string, string][] = [
      ['Requested', 'Assigned'],
      ['Assigned', 'En route'],
      ['En route', 'At pickup'],
      ['At pickup', 'To hospital'],
      ['To hospital', 'Completed'],
    ];
    transitions.forEach(([from, to], index) => {
      expect(items[index + 1]).toHaveTextContent(new RegExp(`${from}.*to.*${to}`));
    });
    items.forEach((item, index) => {
      expect(item.querySelector('time')).toHaveAttribute('dateTime', history[index]?.changedAt);
    });
    // Terminal booking: no actions.
    expect(screen.getByText(/no further actions are available/i)).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /assign|mark|complete|cancel/i }),
    ).not.toBeInTheDocument();
  });

  it('assigns automatically, shows the result and refreshes the dashboard', async () => {
    const { client, onChanged, user, detail } = renderPanel();
    const assigned = makeDetail({
      id: detail.id,
      status: 'ASSIGNED',
      ambulance: summary,
      assignedAt: '2026-12-12T09:01:00.000Z',
      updatedAt: '2026-12-12T09:01:00.000Z',
      statusHistory: [
        historyEntry(null, 'REQUESTED', '2026-12-12T09:00:00.000Z'),
        historyEntry('REQUESTED', 'ASSIGNED', '2026-12-12T09:01:00.000Z'),
      ],
    });
    client.assignBooking.mockResolvedValue(assigned);

    await user.click(await screen.findByRole('button', { name: 'Assign nearest ambulance' }));

    expect(await screen.findByText(/Assigned TS09DM0007 \(ALS\)/)).toBeInTheDocument();
    expect(client.assignBooking).toHaveBeenCalledWith(detail.id);
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Mark en route' })).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Assign nearest ambulance' }),
    ).not.toBeInTheDocument();
  });

  it('on HTTP 409, explains the conflict and reloads the booking, board and fleet', async () => {
    const { client, onChanged, user, detail } = renderPanel();
    // Someone else assigned it meanwhile.
    const latest = makeDetail({
      id: detail.id,
      status: 'ASSIGNED',
      ambulance: summary,
      updatedAt: '2026-12-12T09:01:00.000Z',
    });
    client.assignBooking.mockRejectedValue(conflict('BOOKING_NOT_ASSIGNABLE'));
    const assign = await screen.findByRole('button', { name: 'Assign nearest ambulance' });
    client.getBooking.mockResolvedValue(latest);

    await user.click(assign);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Action not completed');
    expect(alert).toHaveTextContent(/can no longer be assigned/i);
    expect(onChanged).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(client.getBooking).toHaveBeenCalledTimes(2);
    });
    expect(await screen.findByRole('button', { name: 'Mark en route' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Assigned ambulance' })).toHaveTextContent(
      'TS09DM0007',
    );
  });

  it('on a 409 for an invalid status change, keeps the dispatcher informed', async () => {
    const detail = makeDetail({ status: 'ASSIGNED', ambulance: summary });
    const { client, onChanged, user } = renderPanel(detail);
    client.updateBookingStatus.mockRejectedValue(conflict('INVALID_STATUS_TRANSITION'));

    await user.click(await screen.findByRole('button', { name: 'Mark en route' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/no longer allowed/i);
    expect(client.updateBookingStatus).toHaveBeenCalledWith(detail.id, 'EN_ROUTE');
    expect(onChanged).toHaveBeenCalled();
    await waitFor(() => {
      expect(client.getBooking).toHaveBeenCalledTimes(2);
    });
  });

  it('reports no available ambulance without hiding the booking', async () => {
    const { client, user } = renderPanel();
    client.assignBooking.mockRejectedValue(conflict('NO_AMBULANCE_AVAILABLE'));
    await user.click(await screen.findByRole('button', { name: 'Assign nearest ambulance' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/no ambulance is available/i);
    expect(screen.getByRole('button', { name: 'Assign nearest ambulance' })).toBeEnabled();
  });

  it('shows a load failure with a retry, then the booking once the API answers', async () => {
    const detail = makeDetail({ patientName: 'Synthetic Patient Three' });
    const client = createMockClient();
    client.getBooking.mockRejectedValueOnce(networkError()).mockResolvedValue(detail);
    renderWithClient(
      <BookingDetailsPanel bookingId={detail.id} onClose={vi.fn()} onChanged={vi.fn()} />,
      client,
    );
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Details could not be loaded');
    expect(alert).toHaveTextContent(/cannot reach the dispatch api/i);

    await userEvent.setup().click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Synthetic Patient Three')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('reports a server error on an action without crashing', async () => {
    const { client, user } = renderPanel();
    client.assignBooking.mockRejectedValue(
      new ApiError('http', 'HTTP 500', { status: 500, code: 'INTERNAL_ERROR' }),
    );
    await user.click(await screen.findByRole('button', { name: 'Assign nearest ambulance' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/internal error/i);
  });

  it('moves focus into the dialog, keeps it there, and closes on Escape', async () => {
    const { onClose, user } = renderPanel();
    await screen.findByRole('button', { name: 'Assign nearest ambulance' });
    const close = screen.getByRole('button', { name: 'Close booking details' });
    expect(close).toHaveFocus();

    await user.tab({ shift: true });
    expect(screen.getByRole('dialog')).toContainElement(document.activeElement as HTMLElement);
    await user.tab();
    expect(close).toHaveFocus();

    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('keeps focus in the dialog after the pressed action disappears, so Escape still closes it', async () => {
    const detail = makeDetail({ status: 'TO_HOSPITAL', ambulance: summary });
    const { client, onClose, user } = renderPanel(detail);
    client.updateBookingStatus.mockResolvedValue(
      makeDetail({
        id: detail.id,
        status: 'COMPLETED',
        ambulance: summary,
        completedAt: '2026-12-12T09:45:00.000Z',
        updatedAt: '2026-12-12T09:45:00.000Z',
      }),
    );

    await user.click(await screen.findByRole('button', { name: 'Complete booking' }));
    await screen.findByText(/no further actions are available/i);

    expect(screen.getByRole('dialog')).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes on Escape even when focus has left the dialog, and stops listening once closed', async () => {
    const { onClose, user } = renderPanel();
    await screen.findByRole('button', { name: 'Assign nearest ambulance' });
    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.body).toHaveFocus();

    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);

    cleanup();
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  async function completeFromToHospital() {
    const detail = makeDetail({ status: 'TO_HOSPITAL', ambulance: summary });
    const rendered = renderPanel(detail);
    rendered.client.updateBookingStatus.mockResolvedValue(
      makeDetail({
        id: detail.id,
        status: 'COMPLETED',
        ambulance: summary,
        completedAt: '2026-12-12T09:45:00.000Z',
        updatedAt: '2026-12-12T09:45:00.000Z',
      }),
    );
    await rendered.user.click(await screen.findByRole('button', { name: 'Complete booking' }));
    await screen.findByText(/no further actions are available/i);
    const dialog = screen.getByRole('dialog');
    // The pressed button is gone; focus sits on the dialog container.
    expect(dialog).toHaveFocus();
    return { ...rendered, dialog };
  }

  function dialogControls(dialog: HTMLElement): HTMLElement[] {
    return within(dialog).getAllByRole('button');
  }

  async function markEnRouteFromAssigned() {
    const detail = makeDetail({ status: 'ASSIGNED', ambulance: summary });
    const rendered = renderPanel(detail);
    rendered.client.updateBookingStatus.mockResolvedValue(
      makeDetail({
        id: detail.id,
        status: 'EN_ROUTE',
        ambulance: summary,
        updatedAt: '2026-12-12T09:03:00.000Z',
      }),
    );
    await rendered.user.click(await screen.findByRole('button', { name: 'Mark en route' }));
    await screen.findByRole('button', { name: 'Arrived at pickup' });
    const dialog = screen.getByRole('dialog');
    expect(screen.queryByRole('button', { name: 'Mark en route' })).not.toBeInTheDocument();
    expect(dialog).toHaveFocus();
    // Several controls remain, so the first and last are different buttons.
    expect(dialogControls(dialog).map((button) => button.textContent)).toEqual([
      'Close',
      'Arrived at pickup',
      'Cancel booking',
    ]);
    return { ...rendered, dialog };
  }

  it('Tab from the dialog container, after an action removed the focused button, moves to the first control', async () => {
    const { user } = await markEnRouteFromAssigned();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Close booking details' })).toHaveFocus();
  });

  it('Shift+Tab from the dialog container, after an action removed the focused button, moves to the last control', async () => {
    const { user } = await markEnRouteFromAssigned();
    await user.tab({ shift: true });
    expect(screen.getByRole('button', { name: 'Cancel booking' })).toHaveFocus();
  });

  it('wraps from the last control to the first and back without leaving the dialog', async () => {
    const { user } = await markEnRouteFromAssigned();
    await user.tab({ shift: true });
    expect(screen.getByRole('button', { name: 'Cancel booking' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Close booking details' })).toHaveFocus();
    await user.tab({ shift: true });
    expect(screen.getByRole('button', { name: 'Cancel booking' })).toHaveFocus();
  });

  it('never lets Tab or Shift+Tab leave the dialog, however many times it is pressed', async () => {
    const outside = document.createElement('button');
    outside.textContent = 'Outside';
    document.body.prepend(outside);
    try {
      const { dialog, user } = await markEnRouteFromAssigned();
      for (let index = 0; index < 6; index += 1) {
        await user.tab();
        expect(dialog).toContainElement(document.activeElement as HTMLElement);
      }
      dialog.focus();
      for (let index = 0; index < 6; index += 1) {
        await user.tab({ shift: true });
        expect(dialog).toContainElement(document.activeElement as HTMLElement);
      }
      expect(outside).not.toHaveFocus();
    } finally {
      outside.remove();
    }
  });

  it('brings focus back into the dialog if it ever lands outside', async () => {
    const outside = document.createElement('button');
    outside.textContent = 'Outside';
    document.body.append(outside);
    try {
      const { user } = await markEnRouteFromAssigned();
      outside.focus();
      await user.tab();
      expect(screen.getByRole('button', { name: 'Close booking details' })).toHaveFocus();
      outside.focus();
      await user.tab({ shift: true });
      expect(screen.getByRole('button', { name: 'Cancel booking' })).toHaveFocus();
    } finally {
      outside.remove();
    }
  });

  it('still closes on Escape from the dialog container', async () => {
    const { onClose, user } = await completeFromToHospital();
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
