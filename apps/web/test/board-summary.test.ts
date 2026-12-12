import { describe, expect, it } from 'vitest';

import { summarizeBoard } from '../src/features/bookings/booking-presentation';

const shown = [
  { status: 'REQUESTED', priority: 'CRITICAL' },
  { status: 'REQUESTED', priority: 'URGENT' },
  { status: 'ASSIGNED', priority: 'CRITICAL' },
  { status: 'EN_ROUTE', priority: 'NORMAL' },
] as const;

describe('summarizeBoard', () => {
  it('takes the total from the server when it exceeds the bookings received', () => {
    expect(summarizeBoard(shown, 250)).toEqual({
      total: 250,
      shown: 4,
      truncated: true,
      awaitingAssignment: 2,
      critical: 2,
    });
  });

  it('is not truncated when the server total equals the bookings received', () => {
    expect(summarizeBoard(shown, 4)).toEqual({
      total: 4,
      shown: 4,
      truncated: false,
      awaitingAssignment: 2,
      critical: 2,
    });
  });

  it('falls back to the bookings received when no server total is known', () => {
    expect(summarizeBoard(shown, null)).toMatchObject({ total: 4, shown: 4, truncated: false });
  });

  it('never reports fewer in total than are shown, even if the server total is behind', () => {
    // A booking created between the list query and its count can make meta.total briefly lower.
    expect(summarizeBoard(shown, 3)).toMatchObject({ total: 4, shown: 4, truncated: false });
  });

  it('handles an empty board', () => {
    expect(summarizeBoard([], 0)).toEqual({
      total: 0,
      shown: 0,
      truncated: false,
      awaitingAssignment: 0,
      critical: 0,
    });
  });
});
