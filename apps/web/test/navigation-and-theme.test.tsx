import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from '../src/app/App';
import { AnimatedNumber } from '../src/components/ui/AnimatedNumber';
import { THEME_STORAGE_KEY } from '../src/hooks/use-theme';
import {
  createMockClient,
  listResponse,
  makeAmbulance,
  makeBooking,
  renderWithClient,
} from './fixtures';

function stubMatchMedia(matching: (query: string) => boolean): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: matching(query),
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
}

function renderDashboard() {
  const client = createMockClient();
  client.listBookings.mockResolvedValue(
    listResponse([makeBooking({ patientName: 'Synthetic Nav' })]),
  );
  client.listAmbulances.mockResolvedValue([
    makeAmbulance({ vehicleNumber: 'TS09NV0001', status: 'AVAILABLE' }),
    makeAmbulance({ vehicleNumber: 'TS09NV0002', status: 'BUSY' }),
  ]);
  renderWithClient(<App />, client);
  return { client, user: userEvent.setup() };
}

beforeEach(() => {
  window.localStorage.clear();
  document.documentElement.classList.remove('dark');
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Dispatch and Fleet navigation', () => {
  it('opens on Dispatch, with accessible tabs that switch views without reloading data', async () => {
    const { client, user } = renderDashboard();
    await screen.findByText('Synthetic Nav');

    const tabs = within(screen.getByRole('tablist', { name: 'Views' })).getAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual(['Dispatch', 'Fleet']);
    const [dispatchTab, fleetTab] = tabs as [HTMLElement, HTMLElement];
    expect(dispatchTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel', { name: 'Dispatch' })).toBeVisible();
    expect(screen.getByRole('region', { name: 'New booking' })).toBeVisible();
    const calls = client.listAmbulances.mock.calls.length;

    await user.click(fleetTab);
    expect(fleetTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel', { name: 'Fleet' })).toBeVisible();
    expect(screen.queryByRole('tabpanel', { name: 'Dispatch' })).toBeNull();
    // No reload: switching views does not trigger an extra fleet request.
    expect(client.listAmbulances.mock.calls.length).toBe(calls);
  });

  it('supports arrow, Home and End keys with a roving tab stop', async () => {
    const { user } = renderDashboard();
    await screen.findByText('Synthetic Nav');
    const dispatchTab = screen.getByRole('tab', { name: 'Dispatch' });
    const fleetTab = screen.getByRole('tab', { name: 'Fleet' });
    expect(dispatchTab).toHaveAttribute('tabindex', '0');
    expect(fleetTab).toHaveAttribute('tabindex', '-1');

    dispatchTab.focus();
    await user.keyboard('{ArrowRight}');
    expect(fleetTab).toHaveFocus();
    expect(fleetTab).toHaveAttribute('aria-selected', 'true');
    await user.keyboard('{Home}');
    expect(dispatchTab).toHaveFocus();
    await user.keyboard('{End}');
    expect(fleetTab).toHaveFocus();
    await user.keyboard('{ArrowLeft}');
    expect(dispatchTab).toHaveAttribute('aria-selected', 'true');
  });

  it('keeps each view’s state when switching back and forth', async () => {
    const { user } = renderDashboard();
    await screen.findByText('Synthetic Nav');
    await user.click(screen.getByRole('radio', { name: 'Completed' }));
    await user.type(screen.getByLabelText('Patient name'), 'Half-typed name');

    await user.click(screen.getByRole('tab', { name: 'Fleet' }));
    await user.type(screen.getByRole('searchbox', { name: 'Search vehicles' }), '0002');
    await user.click(screen.getByRole('tab', { name: 'Dispatch' }));

    expect(screen.getByRole('radio', { name: 'Completed' })).toBeChecked();
    expect(screen.getByLabelText('Patient name')).toHaveValue('Half-typed name');
    await user.click(screen.getByRole('tab', { name: 'Fleet' }));
    expect(screen.getByRole('searchbox', { name: 'Search vehicles' })).toHaveValue('0002');
  });

  it('opens Fleet with the Available filter from the Ambulances available KPI', async () => {
    const { user } = renderDashboard();
    await screen.findByText('Synthetic Nav');
    const kpi = screen.getByRole('button', { name: /View in Fleet.*Ambulances available/ });
    await user.click(kpi);

    expect(screen.getByRole('tab', { name: 'Fleet' })).toHaveAttribute('aria-selected', 'true');
    const availability = screen.getByRole('group', { name: 'Availability' });
    expect(within(availability).getByRole('radio', { name: 'Available' })).toBeChecked();
    const list = screen.getByRole('list', { name: 'Ambulances' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    expect(list).toHaveTextContent('TS09NV0001');
  });
});

describe('colour theme', () => {
  it('follows the system preference on a first visit and stores nothing until chosen', async () => {
    stubMatchMedia((query) => query === '(prefers-color-scheme: dark)');
    document.documentElement.classList.add('dark'); // as /theme-init.js would
    renderDashboard();
    const toggle = screen.getByRole('button', { name: 'Dark theme' });
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();
    await screen.findByText('Synthetic Nav');
  });

  it('switches theme, remembers an explicit choice, and that choice wins over the system', async () => {
    stubMatchMedia((query) => query === '(prefers-color-scheme: dark)');
    document.documentElement.classList.add('dark');
    const { user } = renderDashboard();
    const toggle = screen.getByRole('button', { name: 'Dark theme' });

    await user.click(toggle);
    expect(document.documentElement).not.toHaveClass('dark');
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(toggle).toHaveAttribute('title', 'Switch to dark theme');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');

    await user.click(toggle);
    expect(document.documentElement).toHaveClass('dark');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    await screen.findByText('Synthetic Nav');
  });
});

describe('animated KPI numbers', () => {
  function controllableFrames() {
    let now = 0;
    const callbacks = new Map<number, FrameRequestCallback>();
    let nextId = 1;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      const id = nextId;
      nextId += 1;
      callbacks.set(id, callback);
      return id;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => {
      callbacks.delete(id);
    });
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    return {
      advance(ms: number) {
        now += ms;
        const pending = [...callbacks.values()];
        callbacks.clear();
        act(() => {
          for (const callback of pending) {
            callback(now);
          }
        });
      },
      pending: () => callbacks.size,
    };
  }

  it('shows the first value immediately and does not animate an unchanged value', () => {
    const frames = controllableFrames();
    const { rerender, container } = render(<AnimatedNumber value={12} />);
    expect(container).toHaveTextContent('12');
    rerender(<AnimatedNumber value={12} />);
    expect(frames.pending()).toBe(0);
  });

  it('counts to a new value in about a third of a second; screen readers get only the target', () => {
    const frames = controllableFrames();
    const { rerender, container } = render(<AnimatedNumber value={0} />);
    rerender(<AnimatedNumber value={10} />);
    frames.advance(100);
    const moving = container.querySelector('[aria-hidden="true"]');
    expect(moving).not.toBeNull();
    const shownMidway = Number(moving?.textContent);
    expect(shownMidway).toBeGreaterThan(0);
    expect(shownMidway).toBeLessThan(10);
    expect(container.querySelector('.sr-only')).toHaveTextContent('10');

    frames.advance(300);
    expect(container.querySelector('[aria-hidden="true"]')).toBeNull();
    expect(container).toHaveTextContent(/^10$/);
  });

  it('jumps straight to the new value when reduced motion is preferred', () => {
    const frames = controllableFrames();
    stubMatchMedia((query) => query === '(prefers-reduced-motion: reduce)');
    const { rerender, container } = render(<AnimatedNumber value={3} />);
    rerender(<AnimatedNumber value={7} />);
    expect(frames.pending()).toBe(0);
    expect(container).toHaveTextContent(/^7$/);
  });
});
