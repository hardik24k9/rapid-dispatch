import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { App } from '../src/app/App';
import { ApiError } from '../src/lib/api/errors';
import {
  conflict,
  createMockClient,
  listResponse,
  makeAmbulance,
  makeBooking,
  makeDetail,
  must,
  networkError,
  renderWithClient,
} from './fixtures';

afterEach(() => {
  vi.useRealTimers();
});

function bookingRows(): HTMLElement[] {
  const list = screen.getByRole('list', { name: 'Bookings, most urgent first' });
  return within(list).getAllByRole('button');
}

describe('Dispatcher dashboard', () => {
  it('shows active bookings most-urgent first, with their key details, and the fleet', async () => {
    const client = createMockClient();
    const normalOld = makeBooking({
      patientName: 'Synthetic Normal',
      priority: 'NORMAL',
      createdAt: '2026-12-12T08:00:00.000Z',
    });
    const urgent = makeBooking({
      patientName: 'Synthetic Urgent',
      priority: 'URGENT',
      createdAt: '2026-12-12T09:10:00.000Z',
    });
    const criticalNew = makeBooking({
      patientName: 'Synthetic Critical New',
      priority: 'CRITICAL',
      createdAt: '2026-12-12T09:30:00.000Z',
    });
    const criticalOld = makeBooking({
      patientName: 'Synthetic Critical Old',
      priority: 'CRITICAL',
      status: 'EN_ROUTE',
      destinationHospital: 'Synthetic Trauma Centre',
      ambulance: {
        id: makeAmbulance().id,
        vehicleNumber: 'TS09DM0009',
        callSign: 'ALS-9',
        type: 'ALS',
      },
      createdAt: '2026-12-12T09:00:00.000Z',
    });
    client.listBookings.mockResolvedValue(
      listResponse([normalOld, urgent, criticalNew, criticalOld]),
    );
    client.listAmbulances.mockResolvedValue([
      makeAmbulance({ vehicleNumber: 'TS09DM0009', status: 'BUSY' }),
      makeAmbulance({ vehicleNumber: 'TS09DM0010', status: 'AVAILABLE' }),
    ]);

    renderWithClient(<App />, client);

    await screen.findByText('Synthetic Critical Old');
    expect(
      bookingRows().map(
        (row) => within(row).getByText(/^Synthetic (Critical|Urgent|Normal)/).textContent,
      ),
    ).toEqual([
      'Synthetic Critical Old',
      'Synthetic Critical New',
      'Synthetic Urgent',
      'Synthetic Normal',
    ]);
    const first = must(bookingRows()[0], 'the first row');
    expect(first).toHaveTextContent(`#${criticalOld.id.slice(0, 8).toUpperCase()}`);
    expect(first).toHaveTextContent('Critical');
    expect(first).toHaveTextContent('En route');
    expect(first).toHaveTextContent('17.4375, 78.4482');
    expect(first).toHaveTextContent('Synthetic Trauma Centre');
    expect(first).toHaveTextContent('TS09DM0009');
    expect(first.querySelector('time')).toHaveAttribute('dateTime', criticalOld.createdAt);
    expect(bookingRows()[1]).toHaveTextContent('Not assigned');

    const fleet = screen.getByRole('list', { name: 'Ambulances' });
    expect(within(fleet).getAllByRole('listitem')).toHaveLength(2);
    expect(client.listBookings).toHaveBeenCalledWith({ limit: 100 }, expect.any(AbortSignal));
  });

  it('refreshes bookings and fleet every five seconds', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const client = createMockClient();
    renderWithClient(<App />, client);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(client.listBookings).toHaveBeenCalledTimes(1);
    expect(client.listAmbulances).toHaveBeenCalledTimes(1);

    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(client.listBookings).toHaveBeenCalledTimes(2);
    expect(client.listAmbulances).toHaveBeenCalledTimes(2);
  });

  it('shows error states when the API is down, without crashing, and recovers on retry', async () => {
    const client = createMockClient();
    client.listBookings.mockRejectedValueOnce(networkError());
    client.listAmbulances.mockRejectedValueOnce(networkError());
    client.listBookings.mockResolvedValue(
      listResponse([makeBooking({ patientName: 'Synthetic Recovered' })]),
    );
    renderWithClient(<App />, client);

    const alerts = await screen.findAllByRole('alert');
    expect(alerts.map((alert) => alert.textContent)).toEqual([
      expect.stringContaining('Bookings could not be refreshed'),
      expect.stringContaining('Fleet could not be refreshed'),
    ]);
    expect(alerts[0]).toHaveTextContent(/cannot reach the dispatch api/i);
    // The rest of the dashboard still works.
    expect(screen.getByRole('button', { name: 'Create booking' })).toBeEnabled();

    await userEvent
      .setup()
      .click(within(must(alerts[0], 'the bookings alert')).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Synthetic Recovered')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
  });

  it('keeps the last bookings on screen when a later refresh fails', async () => {
    const client = createMockClient();
    client.listBookings.mockResolvedValueOnce(
      listResponse([makeBooking({ patientName: 'Synthetic Kept' })]),
    );
    renderWithClient(<App />, client);
    await screen.findByText('Synthetic Kept');

    client.listBookings.mockRejectedValue(new ApiError('invalid-response', 'bad'));
    await userEvent.setup().click(screen.getByRole('button', { name: 'Refresh' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Showing the last bookings received.');
    expect(screen.getByText('Synthetic Kept')).toBeInTheDocument();
  });

  it('shows an empty state when there are no active bookings', async () => {
    renderWithClient(<App />, createMockClient());
    expect(await screen.findByText('No active bookings')).toBeInTheDocument();
  });

  it('switches to completed bookings with an explicit status filter', async () => {
    const client = createMockClient();
    renderWithClient(<App />, client);
    await screen.findByText('No active bookings');
    client.listBookings.mockResolvedValue(
      listResponse([makeBooking({ status: 'COMPLETED', patientName: 'Synthetic Done' })]),
    );

    await userEvent.setup().click(screen.getByRole('radio', { name: 'Completed' }));
    expect(await screen.findByText('Synthetic Done')).toBeInTheDocument();
    expect(client.listBookings).toHaveBeenLastCalledWith(
      { status: 'COMPLETED', limit: 100 },
      expect.any(AbortSignal),
    );
  });

  it('opens booking details from the board and returns focus to the row on close', async () => {
    const client = createMockClient();
    const booking = makeBooking({ patientName: 'Synthetic Selected' });
    client.listBookings.mockResolvedValue(listResponse([booking]));
    client.getBooking.mockResolvedValue(makeDetail({ ...booking }));
    const user = userEvent.setup();
    renderWithClient(<App />, client);

    const row = must((await screen.findByText('Synthetic Selected')).closest('button'), 'the row');
    await user.click(row);
    const dialog = await screen.findByRole('dialog');
    expect(
      await within(dialog).findByRole('region', { name: 'Status history' }),
    ).toBeInTheDocument();
    expect(client.getBooking).toHaveBeenCalledWith(booking.id, expect.any(AbortSignal));
    expect(row).toHaveAttribute('aria-current', 'true');

    await user.click(within(dialog).getByRole('button', { name: 'Close booking details' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(row).toHaveFocus();
  });

  it('refreshes the board and fleet after a 409 conflict in the details panel', async () => {
    const client = createMockClient();
    const booking = makeBooking({ patientName: 'Synthetic Contested', priority: 'CRITICAL' });
    client.listBookings.mockResolvedValue(listResponse([booking]));
    client.getBooking.mockResolvedValue(makeDetail({ ...booking }));
    client.assignBooking.mockRejectedValue(conflict('ASSIGNMENT_CONTENDED'));
    const user = userEvent.setup();
    renderWithClient(<App />, client);

    await user.click(
      must((await screen.findByText('Synthetic Contested')).closest('button'), 'the row'),
    );
    const listCalls = client.listBookings.mock.calls.length;
    const fleetCalls = client.listAmbulances.mock.calls.length;
    await user.click(await screen.findByRole('button', { name: 'Assign nearest ambulance' }));

    expect(await within(screen.getByRole('dialog')).findByRole('alert')).toHaveTextContent(
      /try again in a moment/i,
    );
    await waitFor(() => {
      expect(client.listBookings.mock.calls.length).toBeGreaterThan(listCalls);
      expect(client.listAmbulances.mock.calls.length).toBeGreaterThan(fleetCalls);
    });
  });

  it('refreshes the board after a booking is created, leaving it REQUESTED', async () => {
    const client = createMockClient();
    const created = makeDetail({ patientName: 'Synthetic New', status: 'REQUESTED' });
    client.createBooking.mockResolvedValue(created);
    const user = userEvent.setup();
    renderWithClient(<App />, client);
    await screen.findByText('No active bookings');
    client.listBookings.mockResolvedValue(listResponse([created]));

    await user.click(screen.getByRole('button', { name: 'Fill demo values' }));
    await user.click(screen.getByRole('button', { name: 'Create booking' }));

    const row = (
      await within(screen.getByRole('list', { name: 'Bookings, most urgent first' })).findByText(
        'Synthetic New',
      )
    ).closest('button');
    expect(row).toHaveTextContent('Requested');
    expect(client.assignBooking).not.toHaveBeenCalled();
  });

  it('returns focus to the board row after Escape from the dialog container', async () => {
    const client = createMockClient();
    const booking = makeBooking({ patientName: 'Synthetic Escape', status: 'TO_HOSPITAL' });
    client.listBookings.mockResolvedValue(listResponse([booking]));
    client.getBooking.mockResolvedValue(makeDetail({ ...booking }));
    client.updateBookingStatus.mockResolvedValue(
      makeDetail({ ...booking, status: 'COMPLETED', updatedAt: '2026-12-12T09:45:00.000Z' }),
    );
    const user = userEvent.setup();
    renderWithClient(<App />, client);

    const row = must((await screen.findByText('Synthetic Escape')).closest('button'), 'the row');
    await user.click(row);
    await user.click(await screen.findByRole('button', { name: 'Complete booking' }));
    await screen.findByText(/no further actions are available/i);
    expect(screen.getByRole('dialog')).toHaveFocus();

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(row).toHaveFocus();
  });

  function statTile(label: string | RegExp): HTMLElement {
    return must(
      screen.getByText(label, { selector: 'dt' }).parentElement,
      `the ${String(label)} tile`,
    );
  }

  it('shows the server total and marks the other counts as covering shown bookings only', async () => {
    const client = createMockClient();
    const shown = [
      makeBooking({ priority: 'CRITICAL', status: 'REQUESTED', patientName: 'Synthetic One' }),
      makeBooking({ priority: 'CRITICAL', status: 'ASSIGNED', patientName: 'Synthetic Two' }),
      makeBooking({ priority: 'URGENT', status: 'REQUESTED', patientName: 'Synthetic Three' }),
    ];
    client.listBookings.mockResolvedValue(listResponse(shown, 250));
    renderWithClient(<App />, client);
    await screen.findByText('Synthetic Three');

    const total = statTile('Active bookings');
    expect(within(total).getByText('250')).toBeInTheDocument();
    expect(total).toHaveTextContent('3 most urgent shown');

    const awaiting = statTile('Awaiting assignment');
    expect(within(awaiting).getByText('2')).toBeInTheDocument();
    expect(awaiting).toHaveTextContent('Among the 3 shown, not all 250');

    const critical = statTile('Critical');
    expect(within(critical).getByText('2')).toBeInTheDocument();
    expect(critical).toHaveTextContent('Among the 3 shown, not all 250');

    expect(screen.getByText('Showing the 3 most urgent of 250 bookings.')).toBeInTheDocument();
  });

  it('shows plain counts, without qualifiers, when every booking is shown', async () => {
    const client = createMockClient();
    client.listBookings.mockResolvedValue(
      listResponse([makeBooking({ priority: 'CRITICAL', patientName: 'Synthetic Only' })], 1),
    );
    renderWithClient(<App />, client);
    await screen.findByText('Synthetic Only');

    expect(within(statTile('Active bookings')).getByText('1')).toBeInTheDocument();
    expect(screen.queryByText(/most urgent shown/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Among the/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Showing the/)).not.toBeInTheDocument();
  });

  it('uses the server total for the completed view as well', async () => {
    const client = createMockClient();
    renderWithClient(<App />, client);
    await screen.findByText('No active bookings');
    client.listBookings.mockResolvedValue(
      listResponse([makeBooking({ status: 'COMPLETED', patientName: 'Synthetic Done' })], 140),
    );
    await userEvent.setup().click(screen.getByRole('radio', { name: 'Completed' }));
    await screen.findByText('Synthetic Done');

    expect(within(statTile('Completed bookings')).getByText('140')).toBeInTheDocument();
    expect(statTile('Awaiting assignment')).toHaveTextContent('Among the 1 shown, not all 140');
  });
});
