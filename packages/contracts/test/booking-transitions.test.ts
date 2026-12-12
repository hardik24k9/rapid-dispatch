import { describe, expect, it } from 'vitest';

import {
  BOOKING_STATUSES,
  STATUS_UPDATE_TARGETS,
  canApplyStatusUpdate,
  canAssign,
  canTransition,
  getNextStatuses,
  getStatusUpdateOptions,
  isActiveBookingStatus,
  isTerminalStatus,
  type BookingStatus,
} from '../src/index.js';

// Written out independently of BOOKING_TRANSITIONS so the tests check the rules, not the map against itself.
const EXPECTED_ALLOWED: ReadonlySet<string> = new Set([
  'REQUESTED->ASSIGNED',
  'REQUESTED->CANCELLED',
  'ASSIGNED->EN_ROUTE',
  'ASSIGNED->CANCELLED',
  'EN_ROUTE->AT_PICKUP',
  'EN_ROUTE->CANCELLED',
  'AT_PICKUP->TO_HOSPITAL',
  'AT_PICKUP->CANCELLED',
  'TO_HOSPITAL->COMPLETED',
]);

const ALL_PAIRS: readonly (readonly [BookingStatus, BookingStatus])[] = BOOKING_STATUSES.flatMap(
  (from) => BOOKING_STATUSES.map((to) => [from, to] as const),
);
const ALLOWED_PAIRS = ALL_PAIRS.filter(([from, to]) => EXPECTED_ALLOWED.has(`${from}->${to}`));
const FORBIDDEN_PAIRS = ALL_PAIRS.filter(([from, to]) => !EXPECTED_ALLOWED.has(`${from}->${to}`));

describe('booking lifecycle transitions', () => {
  it('covers every pair of statuses', () => {
    expect(ALL_PAIRS).toHaveLength(49);
    expect(ALLOWED_PAIRS).toHaveLength(9);
    expect(FORBIDDEN_PAIRS).toHaveLength(40);
  });

  it.each(ALLOWED_PAIRS)('allows %s -> %s', (from, to) => {
    expect(canTransition(from, to)).toBe(true);
    expect(getNextStatuses(from)).toContain(to);
  });

  it.each(FORBIDDEN_PAIRS)('forbids %s -> %s', (from, to) => {
    expect(canTransition(from, to)).toBe(false);
    expect(getNextStatuses(from)).not.toContain(to);
  });

  it.each(BOOKING_STATUSES)('never allows %s to transition to itself', (status) => {
    expect(canTransition(status, status)).toBe(false);
  });

  it.each(['COMPLETED', 'CANCELLED'] as const)('treats %s as terminal', (status) => {
    expect(isTerminalStatus(status)).toBe(true);
    expect(getNextStatuses(status)).toEqual([]);
    expect(getStatusUpdateOptions(status)).toEqual([]);
  });

  it.each(['REQUESTED', 'ASSIGNED', 'EN_ROUTE', 'AT_PICKUP', 'TO_HOSPITAL'] as const)(
    'treats %s as non-terminal',
    (status) => {
      expect(isTerminalStatus(status)).toBe(false);
    },
  );

  it('allows cancellation only before TO_HOSPITAL', () => {
    const cancellable = BOOKING_STATUSES.filter((status) => canTransition(status, 'CANCELLED'));
    expect(cancellable).toEqual(['REQUESTED', 'ASSIGNED', 'EN_ROUTE', 'AT_PICKUP']);
  });
});

describe('generic status-update operation', () => {
  it('never targets ASSIGNED or REQUESTED', () => {
    expect(STATUS_UPDATE_TARGETS).not.toContain('ASSIGNED');
    expect(STATUS_UPDATE_TARGETS).not.toContain('REQUESTED');
  });

  it.each(BOOKING_STATUSES)('rejects setting ASSIGNED from %s', (from) => {
    expect(canApplyStatusUpdate(from, 'ASSIGNED')).toBe(false);
  });

  it('does not offer ASSIGNED for a REQUESTED booking', () => {
    expect(getStatusUpdateOptions('REQUESTED')).toEqual(['CANCELLED']);
  });

  it.each(ALL_PAIRS)('agrees with the lifecycle for %s -> %s, except ASSIGNED', (from, to) => {
    const expected = to !== 'ASSIGNED' && EXPECTED_ALLOWED.has(`${from}->${to}`);
    expect(canApplyStatusUpdate(from, to)).toBe(expected);
  });

  it('offers the expected options for each status', () => {
    expect(getStatusUpdateOptions('ASSIGNED')).toEqual(['EN_ROUTE', 'CANCELLED']);
    expect(getStatusUpdateOptions('EN_ROUTE')).toEqual(['AT_PICKUP', 'CANCELLED']);
    expect(getStatusUpdateOptions('AT_PICKUP')).toEqual(['TO_HOSPITAL', 'CANCELLED']);
    expect(getStatusUpdateOptions('TO_HOSPITAL')).toEqual(['COMPLETED']);
  });
});

describe('explicit assignment operation', () => {
  it.each(BOOKING_STATUSES)('is allowed only from REQUESTED (checking %s)', (status) => {
    expect(canAssign(status)).toBe(status === 'REQUESTED');
  });
});

describe('active booking statuses', () => {
  it('match the statuses that hold an ambulance exclusively', () => {
    const active = BOOKING_STATUSES.filter(isActiveBookingStatus);
    expect(active).toEqual(['ASSIGNED', 'EN_ROUTE', 'AT_PICKUP', 'TO_HOSPITAL']);
  });
});
