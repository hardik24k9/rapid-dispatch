import { describe, expect, it } from 'vitest';

import { isValidCoordinates, normalizeVehicleNumber } from '../src/index.js';

describe('normalizeVehicleNumber', () => {
  it('trims surrounding whitespace and upper-cases', () => {
    expect(normalizeVehicleNumber('  ts09zz0001 ')).toBe('TS09ZZ0001');
  });

  it('keeps internal characters so no regional format is imposed', () => {
    expect(normalizeVehicleNumber('ts 09 ab-1234')).toBe('TS 09 AB-1234');
  });
});

describe('isValidCoordinates', () => {
  it.each([
    [17.385, 78.4867],
    [-90, -180],
    [90, 180],
  ])('accepts latitude %d, longitude %d', (latitude, longitude) => {
    expect(isValidCoordinates({ latitude, longitude })).toBe(true);
  });

  it.each([
    [90.0001, 0],
    [-90.0001, 0],
    [0, 180.0001],
    [0, -180.0001],
    [Number.NaN, 0],
    [0, Number.POSITIVE_INFINITY],
  ])('rejects latitude %d, longitude %d', (latitude, longitude) => {
    expect(isValidCoordinates({ latitude, longitude })).toBe(false);
  });
});
