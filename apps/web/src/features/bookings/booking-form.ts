import {
  createBookingRequestSchema,
  type BookingPriority,
  type CreateBookingRequest,
  type ValidationIssue,
} from '@rapid-dispatch/contracts';

export interface BookingFormValues {
  patientName: string;
  patientPhone: string;
  pickupLatitude: string;
  pickupLongitude: string;
  destinationHospital: string;
  priority: BookingPriority;
}

export type BookingFormField = keyof BookingFormValues;
export type BookingFormErrors = Partial<Record<BookingFormField, string>>;

export type BookingFormResult =
  { ok: true; request: CreateBookingRequest } | { ok: false; errors: BookingFormErrors };

export const BOOKING_FORM_FIELDS: readonly BookingFormField[] = [
  'patientName',
  'patientPhone',
  'pickupLatitude',
  'pickupLongitude',
  'destinationHospital',
  'priority',
];

export const EMPTY_BOOKING_FORM: BookingFormValues = {
  patientName: '',
  patientPhone: '',
  pickupLatitude: '',
  pickupLongitude: '',
  destinationHospital: '',
  priority: 'NORMAL',
};

const DECIMAL_PATTERN = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)$/;

const RANGE_MESSAGES: Partial<Record<BookingFormField, string>> = {
  pickupLatitude: 'Latitude must be between -90 and 90',
  pickupLongitude: 'Longitude must be between -180 and 180',
};

function isFormField(value: unknown): value is BookingFormField {
  return (BOOKING_FORM_FIELDS as readonly unknown[]).includes(value);
}

function parseCoordinate(raw: string): number | 'missing' | 'invalid' {
  const text = raw.trim();
  if (text === '') {
    return 'missing';
  }
  return DECIMAL_PATTERN.test(text) ? Number(text) : 'invalid';
}

/**
 * Validates the form with the shared create-booking contract, the same schema the API uses.
 * Coordinates are typed as text, so they are converted here first.
 */
export function validateBookingForm(values: BookingFormValues): BookingFormResult {
  const errors: BookingFormErrors = {};
  const latitude = parseCoordinate(values.pickupLatitude);
  const longitude = parseCoordinate(values.pickupLongitude);
  for (const [field, parsed] of [
    ['pickupLatitude', latitude],
    ['pickupLongitude', longitude],
  ] as const) {
    if (parsed === 'missing') errors[field] = 'Required';
    if (parsed === 'invalid') errors[field] = 'Enter a number, for example 17.4375';
  }

  const result = createBookingRequestSchema.safeParse({
    patientName: values.patientName,
    patientPhone: values.patientPhone,
    pickupLatitude: typeof latitude === 'number' ? latitude : 0,
    pickupLongitude: typeof longitude === 'number' ? longitude : 0,
    destinationHospital: values.destinationHospital,
    priority: values.priority,
  });

  if (result.success && Object.keys(errors).length === 0) {
    return { ok: true, request: result.data };
  }
  if (!result.success) {
    for (const issue of result.error.issues) {
      const field = issue.path[0];
      if (!isFormField(field) || errors[field] !== undefined) {
        continue;
      }
      errors[field] = messageFor(field, issue);
    }
  }
  return { ok: false, errors };
}

function messageFor(
  field: BookingFormField,
  issue: { code: string; message: string; origin?: unknown; maximum?: unknown },
): string {
  if (issue.code === 'too_small' && issue.origin === 'string') {
    return 'Required';
  }
  if (issue.code === 'too_big' && issue.origin === 'string') {
    return `Must be at most ${String(issue.maximum)} characters`;
  }
  const range = RANGE_MESSAGES[field];
  if (range !== undefined && (issue.code === 'too_big' || issue.code === 'too_small')) {
    return range;
  }
  if (field === 'priority') {
    return 'Choose a priority';
  }
  return issue.message;
}

/**
 * Field errors from an API validation response. Paths look like "body.patientName"; only
 * paths naming a form field are used. Messages come from the shared contract.
 */
export function fieldErrorsFromIssues(issues: readonly ValidationIssue[]): BookingFormErrors {
  const errors: BookingFormErrors = {};
  for (const issue of issues) {
    const field = issue.path.replace(/^body\./, '');
    if (isFormField(field) && errors[field] === undefined) {
      errors[field] = issue.message;
    }
  }
  return errors;
}

/** The errors without the given field's message. */
export function withoutFieldError(
  errors: BookingFormErrors,
  field: BookingFormField,
): BookingFormErrors {
  return Object.fromEntries(Object.entries(errors).filter(([key]) => key !== field));
}
