import { describe, expect, it } from 'vitest';

import { sortBookingsForBoard } from '../src/features/bookings/board-sort';

function item(id: string, priority: 'CRITICAL' | 'URGENT' | 'NORMAL', createdAt: string) {
  return { id, priority, createdAt };
}

describe('sortBookingsForBoard', () => {
  it('puts CRITICAL first, then URGENT, then NORMAL, whatever their age', () => {
    const sorted = sortBookingsForBoard([
      item('a', 'NORMAL', '2026-12-12T08:00:00.000Z'),
      item('b', 'URGENT', '2026-12-12T08:30:00.000Z'),
      item('c', 'CRITICAL', '2026-12-12T09:59:00.000Z'),
      item('d', 'NORMAL', '2026-12-12T07:00:00.000Z'),
      item('e', 'CRITICAL', '2026-12-12T09:00:00.000Z'),
    ]);
    expect(sorted.map((booking) => booking.priority)).toEqual([
      'CRITICAL',
      'CRITICAL',
      'URGENT',
      'NORMAL',
      'NORMAL',
    ]);
  });

  it('puts the oldest booking first within a priority', () => {
    const sorted = sortBookingsForBoard([
      item('newest', 'URGENT', '2026-12-12T09:30:00.000Z'),
      item('oldest', 'URGENT', '2026-12-12T09:00:00.000Z'),
      item('middle', 'URGENT', '2026-12-12T09:15:00.000Z'),
    ]);
    expect(sorted.map((booking) => booking.id)).toEqual(['oldest', 'middle', 'newest']);
  });

  it('compares timestamps as instants, not as text', () => {
    // 08:00 at +05:30 is 02:30 UTC, earlier than 03:00 UTC, although its text sorts later.
    const sorted = sortBookingsForBoard([
      item('second', 'NORMAL', '2026-12-12T03:00:00.000Z'),
      item('first', 'NORMAL', '2026-12-12T08:00:00.000+05:30'),
    ]);
    expect(sorted.map((booking) => booking.id)).toEqual(['first', 'second']);
  });

  it('breaks ties on identical priority and time by id, for every input order', () => {
    const same = '2026-12-12T09:00:00.000Z';
    const orders = [
      [item('c', 'CRITICAL', same), item('a', 'CRITICAL', same), item('b', 'CRITICAL', same)],
      [item('b', 'CRITICAL', same), item('a', 'CRITICAL', same), item('c', 'CRITICAL', same)],
      [item('a', 'CRITICAL', same), item('b', 'CRITICAL', same), item('c', 'CRITICAL', same)],
    ];
    for (const order of orders) {
      expect(sortBookingsForBoard(order).map((booking) => booking.id)).toEqual(['a', 'b', 'c']);
    }
  });

  it('returns a new array and leaves the input untouched', () => {
    const input = [
      item('b', 'NORMAL', '2026-12-12T09:00:00.000Z'),
      item('a', 'CRITICAL', '2026-12-12T09:00:00.000Z'),
    ];
    const snapshot = [...input];
    const sorted = sortBookingsForBoard(input);
    expect(sorted).not.toBe(input);
    expect(input).toEqual(snapshot);
  });
});
