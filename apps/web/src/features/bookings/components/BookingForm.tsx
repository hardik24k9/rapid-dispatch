import {
  BOOKING_PRIORITIES,
  DESTINATION_HOSPITAL_MAX_LENGTH,
  PATIENT_NAME_MAX_LENGTH,
  PATIENT_PHONE_MAX_LENGTH,
  type BookingDetailResponse,
  type BookingPriority,
} from '@rapid-dispatch/contracts';
import { useId, useState, type ReactNode, type SyntheticEvent } from 'react';

import { Alert } from '../../../components/ui/Alert';
import { Button } from '../../../components/ui/Button';
import { cx } from '../../../components/ui/cx';
import { AlertIcon } from '../../../components/ui/icons';
import { Spinner } from '../../../components/ui/Spinner';
import { useApiClient } from '../../../lib/api/api-context';
import { describeApiError, isApiError } from '../../../lib/api/errors';
import {
  EMPTY_BOOKING_FORM,
  fieldErrorsFromIssues,
  validateBookingForm,
  withoutFieldError,
  type BookingFormErrors,
  type BookingFormField,
  type BookingFormValues,
} from '../booking-form';
import { PRIORITY_ACCENTS, PRIORITY_LABELS, shortReference } from '../booking-presentation';

type Feedback =
  { kind: 'success'; booking: BookingDetailResponse } | { kind: 'error'; message: string } | null;

const PRIORITY_HINTS: Record<BookingPriority, string> = {
  CRITICAL: 'Life-threatening',
  URGENT: 'Serious, time-sensitive',
  NORMAL: 'Stable',
};

/** Synthetic values for demonstrations. Never real patient data. */
const DEMO_VALUES: BookingFormValues = {
  patientName: 'Demo Patient',
  patientPhone: '+91 90000 00000',
  pickupLatitude: '17.4375',
  pickupLongitude: '78.4482',
  destinationHospital: 'Demo General Hospital',
  priority: 'URGENT',
};

export interface BookingFormProps {
  /** Called after the API has created the booking. It stays REQUESTED until assigned. */
  onCreated: (booking: BookingDetailResponse) => void;
  onView: (id: string) => void;
}

export function BookingForm({ onCreated, onView }: BookingFormProps) {
  const client = useApiClient();
  const idPrefix = useId();
  const [values, setValues] = useState<BookingFormValues>(EMPTY_BOOKING_FORM);
  const [errors, setErrors] = useState<BookingFormErrors>({});
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);

  const fieldId = (field: BookingFormField): string => `${idPrefix}-${field}`;

  const update = (field: BookingFormField, value: string): void => {
    setValues((current) => ({ ...current, [field]: value }));
    if (errors[field] !== undefined) {
      setErrors((current) => withoutFieldError(current, field));
    }
  };

  const focusFirstError = (found: BookingFormErrors): void => {
    const first = (Object.keys(EMPTY_BOOKING_FORM) as BookingFormField[]).find(
      (field) => found[field] !== undefined,
    );
    if (first !== undefined) {
      document.getElementById(fieldId(first))?.focus();
    }
  };

  const onSubmit = async (event: SyntheticEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (submitting) {
      return;
    }
    setFeedback(null);
    const result = validateBookingForm(values);
    if (!result.ok) {
      setErrors(result.errors);
      focusFirstError(result.errors);
      return;
    }
    setErrors({});
    setSubmitting(true);
    try {
      const booking = await client.createBooking(result.request);
      setValues(EMPTY_BOOKING_FORM);
      setFeedback({ kind: 'success', booking });
      onCreated(booking);
    } catch (error) {
      if (isApiError(error) && error.code === 'VALIDATION_ERROR') {
        const fieldErrors = fieldErrorsFromIssues(error.issues);
        setErrors(fieldErrors);
        focusFirstError(fieldErrors);
      }
      setFeedback({ kind: 'error', message: describeApiError(error) });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form
      noValidate
      aria-describedby={`${idPrefix}-intro`}
      onSubmit={(event) => {
        void onSubmit(event);
      }}
      className="space-y-4 lg:space-y-3.5"
    >
      <p id={`${idPrefix}-intro`} className="text-sm text-fg-muted">
        All fields are required. Bookings stay{' '}
        <strong className="font-semibold text-fg">Requested</strong> until an ambulance is assigned.
      </p>

      <TextField
        id={fieldId('patientName')}
        label="Patient name"
        value={values.patientName}
        error={errors.patientName}
        maxLength={PATIENT_NAME_MAX_LENGTH}
        autoComplete="off"
        onChange={(value) => {
          update('patientName', value);
        }}
      />
      <TextField
        id={fieldId('patientPhone')}
        label="Patient phone"
        type="tel"
        inputMode="tel"
        value={values.patientPhone}
        error={errors.patientPhone}
        maxLength={PATIENT_PHONE_MAX_LENGTH}
        autoComplete="off"
        hint="Digits, with an optional + and spaces or hyphens"
        onChange={(value) => {
          update('patientPhone', value);
        }}
      />
      <div className="grid grid-cols-1 gap-3 min-[22rem]:grid-cols-2">
        <TextField
          id={fieldId('pickupLatitude')}
          label="Pickup latitude"
          inputMode="decimal"
          placeholder="e.g. 17.4375"
          value={values.pickupLatitude}
          error={errors.pickupLatitude}
          onChange={(value) => {
            update('pickupLatitude', value);
          }}
        />
        <TextField
          id={fieldId('pickupLongitude')}
          label="Pickup longitude"
          inputMode="decimal"
          placeholder="e.g. 78.4482"
          value={values.pickupLongitude}
          error={errors.pickupLongitude}
          onChange={(value) => {
            update('pickupLongitude', value);
          }}
        />
      </div>
      <TextField
        id={fieldId('destinationHospital')}
        label="Destination hospital"
        value={values.destinationHospital}
        error={errors.destinationHospital}
        maxLength={DESTINATION_HOSPITAL_MAX_LENGTH}
        autoComplete="off"
        onChange={(value) => {
          update('destinationHospital', value);
        }}
      />

      <fieldset
        aria-describedby={
          errors.priority === undefined ? undefined : `${fieldId('priority')}-error`
        }
      >
        <legend className="text-sm font-medium text-fg">Priority</legend>
        <div className="mt-1.5 grid grid-cols-1 gap-2 min-[22rem]:grid-cols-3">
          {BOOKING_PRIORITIES.map((priority, index) => (
            <label
              key={priority}
              className={cx(
                'flex min-w-0 cursor-pointer flex-col rounded-md border px-2 py-2 text-sm',
                'has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-focus',
                'motion-safe:transition-colors',
                values.priority === priority
                  ? PRIORITY_ACCENTS[priority].selected
                  : 'border-field-line bg-surface hover:border-fg-subtle hover:bg-surface-muted',
              )}
            >
              <span className="flex items-center gap-2">
                <input
                  id={index === 0 ? fieldId('priority') : undefined}
                  type="radio"
                  name={`${idPrefix}-priority`}
                  value={priority}
                  checked={values.priority === priority}
                  onChange={() => {
                    update('priority', priority);
                  }}
                  className="accent-sky-700 dark:accent-sky-400"
                />
                <span className="font-semibold">{PRIORITY_LABELS[priority]}</span>
              </span>
              <span className="mt-0.5 text-xs text-fg-muted">{PRIORITY_HINTS[priority]}</span>
            </label>
          ))}
        </div>
        <FieldError id={`${fieldId('priority')}-error`} message={errors.priority} />
      </fieldset>

      {/* Always mounted, so the result is announced when it appears. */}
      <div aria-live="polite" className="empty:hidden">
        {feedback?.kind === 'success' ? (
          <Alert
            tone="success"
            title={`Booking #${shortReference(feedback.booking.id)} created`}
            action={
              <Button
                size="sm"
                onClick={() => {
                  onView(feedback.booking.id);
                }}
              >
                View
              </Button>
            }
          >
            Status: Requested. It will not be dispatched until you assign it.
          </Alert>
        ) : null}
        {feedback?.kind === 'error' ? (
          <Alert tone="error" title="Booking not created">
            {feedback.message}
          </Alert>
        ) : null}
      </div>

      <div className="flex flex-wrap-reverse items-center justify-between gap-2 border-t border-line pt-4">
        <Button
          variant="ghost"
          size="sm"
          disabled={submitting}
          onClick={() => {
            setValues(DEMO_VALUES);
            setErrors({});
            setFeedback(null);
          }}
        >
          Fill demo values
        </Button>
        <Button type="submit" variant="primary" disabled={submitting} aria-busy={submitting}>
          {submitting ? (
            <>
              <Spinner /> Creating…
            </>
          ) : (
            'Create booking'
          )}
        </Button>
      </div>
    </form>
  );
}

function TextField({
  id,
  label,
  value,
  error,
  hint,
  onChange,
  type = 'text',
  inputMode,
  placeholder,
  maxLength,
  autoComplete,
}: {
  id: string;
  label: string;
  value: string;
  error: string | undefined;
  hint?: string;
  onChange: (value: string) => void;
  type?: 'text' | 'tel';
  inputMode?: 'text' | 'tel' | 'decimal';
  placeholder?: string;
  maxLength?: number;
  autoComplete?: string;
}) {
  const describedBy = [
    hint === undefined ? null : `${id}-hint`,
    error === undefined ? null : `${id}-error`,
  ]
    .filter((part): part is string => part !== null)
    .join(' ');
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium text-fg">
        {label}
      </label>
      <input
        id={id}
        type={type}
        inputMode={inputMode}
        placeholder={placeholder}
        maxLength={maxLength}
        autoComplete={autoComplete}
        required
        value={value}
        aria-invalid={error === undefined ? undefined : true}
        aria-describedby={describedBy === '' ? undefined : describedBy}
        onChange={(event) => {
          onChange(event.target.value);
        }}
        className={cx(
          'mt-1 block h-10 w-full rounded-md border bg-field px-3 text-base text-fg shadow-xs placeholder:text-fg-subtle sm:text-sm',
          'focus:border-focus focus:outline-2 focus:outline-offset-0 focus:outline-focus',
          'pointer-coarse:h-11',
          error === undefined
            ? 'border-field-line hover:border-fg-subtle'
            : 'border-red-600 bg-red-50/40 dark:border-red-400 dark:bg-red-500/10',
        )}
      />
      {hint === undefined ? null : (
        <p id={`${id}-hint`} className="mt-1 text-xs text-fg-subtle">
          {hint}
        </p>
      )}
      <FieldError id={`${id}-error`} message={error} />
    </div>
  );
}

function FieldError({ id, message }: { id: string; message: string | undefined }): ReactNode {
  if (message === undefined) {
    return null;
  }
  return (
    <p
      id={id}
      className="mt-1 flex items-start gap-1.5 text-sm font-medium text-red-700 dark:text-red-300"
    >
      <AlertIcon className="mt-0.5 h-3.5 w-3.5" />
      {message}
    </p>
  );
}
