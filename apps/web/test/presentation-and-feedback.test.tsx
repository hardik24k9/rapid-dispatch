import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { App } from '../src/app/App';
import { Alert } from '../src/components/ui/Alert';
import { Badge } from '../src/components/ui/Badge';
import { Button, buttonClasses } from '../src/components/ui/Button';
import { PriorityBadge, StatusBadge } from '../src/features/bookings/components/BookingBadges';
import { BookingDetailsPanel } from '../src/features/bookings/components/BookingDetailsPanel';
import { BookingForm } from '../src/features/bookings/components/BookingForm';
import { StatusHistory } from '../src/features/bookings/components/StatusHistory';
import {
  createMockClient,
  historyEntry,
  listResponse,
  makeAmbulance,
  makeBooking,
  makeDetail,
  must,
  networkError,
  renderWithClient,
} from './fixtures';

describe('shared UI pieces', () => {
  it('buttons default to type="button" and get larger touch targets on coarse pointers', () => {
    render(<Button>Save</Button>);
    const button = screen.getByRole('button', { name: 'Save' });
    expect(button).toHaveAttribute('type', 'button');
    expect(buttonClasses('secondary', 'sm')).toContain('pointer-coarse:h-10');
    expect(buttonClasses('primary', 'md')).toContain('pointer-coarse:h-11');
  });

  it('keeps icons out of the accessibility tree', () => {
    render(
      <Alert tone="error" title="Something failed">
        Details
      </Alert>,
    );
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Something failed');
    for (const svg of alert.querySelectorAll('svg')) {
      expect(svg).toHaveAttribute('aria-hidden', 'true');
    }
    expect(alert).toHaveAccessibleName('');
  });

  it('draws priorities as upper-case tags and statuses as pills with a decorative dot', () => {
    render(
      <>
        <PriorityBadge priority="CRITICAL" />
        <StatusBadge status="REQUESTED" />
        <Badge tone="info">ALS</Badge>
      </>,
    );
    const priority = screen.getByText('Critical');
    expect(priority.className).toContain('uppercase');
    expect(priority.querySelector('[aria-hidden="true"]')).toBeNull();

    const status = screen.getByText('Requested');
    expect(status.className).toContain('rounded-full');
    expect(status.className).not.toContain('uppercase');
    expect(status.querySelector('[aria-hidden="true"]')).not.toBeNull();
    // A newly requested booking is not drawn in the same colours as the Urgent priority.
    expect(status.className).toContain('bg-orange-50');
  });

  it('reads the status history chronologically and marks the latest entry', () => {
    render(
      <StatusHistory
        entries={[
          historyEntry(null, 'REQUESTED', '2026-12-12T09:00:00.000Z'),
          historyEntry('REQUESTED', 'ASSIGNED', '2026-12-12T09:01:00.000Z'),
        ]}
      />,
    );
    const items = within(screen.getByRole('list', { name: 'Status history' })).getAllByRole(
      'listitem',
    );
    expect(items[0]).toHaveTextContent(/^Created as\s*Requested/);
    expect(items[1]).toHaveTextContent(/Requested.*to.*Assigned/);
    const marker = must(items[1]?.querySelector('span[aria-hidden="true"].bg-sky-700'), 'marker');
    expect(marker).toBeInTheDocument();
  });
});

describe('dashboard header and layout', () => {
  it('has a quick-create button that goes to the booking form from any view and focuses it', async () => {
    const client = createMockClient();
    renderWithClient(<App />, client);
    await screen.findByText('No active bookings');
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Patient name'), 'Kept draft');
    await user.click(screen.getByRole('tab', { name: 'Fleet' }));

    await user.click(screen.getByRole('button', { name: 'New booking' }));
    expect(screen.getByRole('tab', { name: 'Dispatch' })).toHaveAttribute('aria-selected', 'true');
    await waitFor(() => {
      expect(screen.getByLabelText('Patient name')).toHaveFocus();
    });
    // The form keeps what was typed before.
    expect(screen.getByLabelText('Patient name')).toHaveValue('Kept draft');
    // The Refresh button keeps its accessible name even when its label is visually hidden.
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeInTheDocument();
  });

  it('shows when the data is current, and says "Last update" while refreshes fail', async () => {
    const client = createMockClient();
    client.listBookings.mockResolvedValue(
      listResponse([makeBooking({ patientName: 'Synthetic A' })]),
    );
    client.listAmbulances.mockResolvedValue([makeAmbulance()]);
    renderWithClient(<App />, client);
    expect(screen.getByText('Connecting…')).toBeInTheDocument();
    await screen.findByText('Synthetic A');
    expect(screen.getByText(/^Updated /)).toBeInTheDocument();

    client.listBookings.mockRejectedValue(networkError());
    await userEvent.setup().click(screen.getByRole('button', { name: 'Refresh' }));
    await screen.findByRole('alert');
    expect(screen.getByText(/^Last update /)).toBeInTheDocument();
    expect(screen.getByText('Synthetic A')).toBeInTheDocument();
  });
});

describe('feedback for screen-reader users', () => {
  it('creates the form feedback region before there is anything to announce', async () => {
    const client = createMockClient();
    client.createBooking.mockResolvedValue(makeDetail());
    const { container } = renderWithClient(
      <BookingForm onCreated={vi.fn()} onView={vi.fn()} />,
      client,
    );
    const region = must(container.querySelector('[aria-live="polite"]'), 'live region');
    expect(region).toBeEmptyDOMElement();

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Fill demo values' }));
    await user.click(screen.getByRole('button', { name: 'Create booking' }));
    await waitFor(() => {
      expect(region).toHaveTextContent(/created/);
    });
  });

  it('marks every booking field as required', () => {
    renderWithClient(<BookingForm onCreated={vi.fn()} onView={vi.fn()} />, createMockClient());
    for (const label of [
      'Patient name',
      'Patient phone',
      'Pickup latitude',
      'Pickup longitude',
      'Destination hospital',
    ]) {
      expect(screen.getByLabelText(label)).toBeRequired();
    }
  });

  it('announces dispatch results through a region that exists before the action', async () => {
    const detail = makeDetail({ status: 'REQUESTED' });
    const client = createMockClient();
    client.getBooking.mockResolvedValue(detail);
    client.assignBooking.mockResolvedValue({
      ...detail,
      status: 'ASSIGNED',
      ambulance: {
        id: makeAmbulance().id,
        vehicleNumber: 'TS09DM0001',
        callSign: null,
        type: 'ALS',
      },
      assignedAt: '2026-12-12T09:05:00.000Z',
      updatedAt: '2026-12-12T09:05:00.000Z',
    });
    renderWithClient(
      <BookingDetailsPanel bookingId={detail.id} onClose={vi.fn()} onChanged={vi.fn()} />,
      client,
    );
    const assign = await screen.findByRole('button', { name: 'Assign nearest ambulance' });
    const dialog = screen.getByRole('dialog');
    const region = must(dialog.querySelector('[aria-live="polite"]'), 'live region');
    expect(region).toBeEmptyDOMElement();
    // The rule behind automatic assignment is explained next to the button.
    expect(dialog).toHaveTextContent(/nearest available ambulance/i);

    await userEvent.setup().click(assign);
    await waitFor(() => {
      expect(region).toHaveTextContent('Assigned TS09DM0001 (ALS)');
    });
  });
});

describe('independent scrolling in the wide layout', () => {
  function stubMatchMedia(matches: boolean): void {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('makes the board rows and the fleet rows focusable scroll regions on wide screens', async () => {
    stubMatchMedia(true);
    const client = createMockClient();
    client.listBookings.mockResolvedValue(
      listResponse([makeBooking({ patientName: 'Synthetic W' })]),
    );
    client.listAmbulances.mockResolvedValue([makeAmbulance()]);
    renderWithClient(<App />, client);
    await screen.findByText('Synthetic W');

    const rows = screen.getByRole('region', { name: 'Booking rows' });
    expect(rows).toHaveAttribute('tabindex', '0');
    expect(rows.className).toContain('lg:overflow-y-auto');
    // Only the rows scroll: the filters stay outside the scroll area.
    expect(within(rows).queryByRole('radio')).toBeNull();
    expect(within(rows).getByRole('list', { name: 'Bookings, most urgent first' })).toBeVisible();

    // The booking form never gets a scroll area of its own.
    expect(
      screen.getByRole('region', { name: 'New booking' }).querySelector('[tabindex="0"]'),
    ).toBeNull();

    await userEvent.setup().click(screen.getByRole('tab', { name: 'Fleet' }));
    const fleet = await screen.findByRole('region', { name: 'Ambulance rows' });
    expect(fleet).toHaveAttribute('tabindex', '0');
    // Summary, search and filters stay outside the scroll area.
    expect(within(fleet).queryByRole('searchbox')).toBeNull();
    expect(within(fleet).queryByRole('radio')).toBeNull();
  });

  it('lets the page scroll instead when the layout stacks (tablet and mobile)', async () => {
    stubMatchMedia(false);
    const client = createMockClient();
    client.listBookings.mockResolvedValue(
      listResponse([makeBooking({ patientName: 'Synthetic N' })]),
    );
    client.listAmbulances.mockResolvedValue([makeAmbulance()]);
    renderWithClient(<App />, client);
    await screen.findByText('Synthetic N');
    expect(screen.queryByRole('region', { name: 'Booking rows' })).toBeNull();
    await userEvent.setup().click(screen.getByRole('tab', { name: 'Fleet' }));
    expect(screen.queryByRole('region', { name: 'Ambulance rows' })).toBeNull();
    expect(screen.getByRole('list', { name: 'Ambulances' })).toBeInTheDocument();
  });

  it('keeps the dispatch actions outside the scrolling booking details', async () => {
    const detail = makeDetail({ status: 'ASSIGNED' });
    const client = createMockClient();
    client.getBooking.mockResolvedValue(detail);
    renderWithClient(
      <BookingDetailsPanel bookingId={detail.id} onClose={vi.fn()} onChanged={vi.fn()} />,
      client,
    );
    const scrolling = await screen.findByRole('region', { name: 'Booking information' });
    expect(scrolling).toHaveAttribute('tabindex', '0');
    expect(scrolling.className).toContain('overflow-y-auto');
    const actions = screen.getByRole('region', { name: 'Dispatch actions' });
    expect(scrolling).not.toContainElement(actions);
    expect(within(actions).getByRole('button', { name: 'Mark en route' })).toBeInTheDocument();
    expect(within(scrolling).getByRole('list', { name: 'Status history' })).toBeInTheDocument();
  });
});
