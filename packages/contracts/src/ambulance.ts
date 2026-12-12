export const VEHICLE_NUMBER_MAX_LENGTH = 32;
export const CALL_SIGN_MAX_LENGTH = 32;

/**
 * Vehicle numbers are stored trimmed and upper-case so that lookups and
 * uniqueness are not affected by input formatting. No regional format is imposed.
 */
export function normalizeVehicleNumber(raw: string): string {
  return raw.trim().toUpperCase();
}
