import type { BookingStatus, StatusUpdateTarget } from '@rapid-dispatch/contracts';
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';

import { Button } from '../../../components/ui/Button';
import { Spinner } from '../../../components/ui/Spinner';
import { getBookingActions, STATUS_ACTION_LABELS } from '../booking-actions';
import { STATUS_LABELS } from '../booking-presentation';

/**
 * Which action is in progress: automatic assignment ('assign'), assignment of a chosen
 * ambulance ('assign:<id>') or a target status.
 */
export type PendingAction = 'assign' | `assign:${string}` | StatusUpdateTarget | null;

export interface BookingActionsProps {
  status: BookingStatus;
  pending: PendingAction;
  onAssign: () => void;
  onStatusChange: (status: StatusUpdateTarget) => void;
  /** Shown in the cancellation dialog so the right booking is cancelled. */
  cancelContext?: CancelContext;
}

export interface CancelContext {
  reference: string;
  patientName: string;
  priority: string;
  status: string;
  destination: string;
  ambulance: string | null;
}

/**
 * Buttons for the actions the shared transition map allows from `status`. Cancelling asks for
 * confirmation in place, because it cannot be undone.
 */
export function BookingActions({
  status,
  pending,
  onAssign,
  onStatusChange,
  cancelContext,
}: BookingActionsProps) {
  const actions = getBookingActions(status);
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const cancelButtonRef = useRef<HTMLButtonElement>(null);

  /** Keep booking, Escape or the backdrop: nothing changed, so focus returns to the trigger. */
  const dismissCancelDialog = (): void => {
    setConfirmingCancel(false);
    requestAnimationFrame(() => {
      const trigger = cancelButtonRef.current;
      if (trigger !== null && trigger.isConnected && !trigger.disabled) {
        trigger.focus();
      }
    });
  };

  /**
   * Confirmed: the request starts and the trigger is disabled (and removed on success), so focus
   * is not sent back to it. The caller places focus according to the outcome.
   */
  const confirmCancel = (): void => {
    setConfirmingCancel(false);
    onStatusChange('CANCELLED');
  };
  const busy = pending !== null;

  if (actions.isTerminal) {
    return (
      <p className="text-sm text-fg-muted">
        This booking is {STATUS_LABELS[status].toLowerCase()}. No further actions are available.
      </p>
    );
  }

  const progressTargets = actions.statusTargets.filter((target) => target !== 'CANCELLED');
  const canCancel = actions.statusTargets.includes('CANCELLED');

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        {actions.canAssign ? (
          <Button
            variant="primary"
            disabled={busy}
            aria-busy={pending === 'assign'}
            onClick={onAssign}
          >
            {pending === 'assign' ? <Spinner /> : null}
            Assign nearest ambulance
          </Button>
        ) : null}
        {progressTargets.map((target) => (
          <Button
            key={target}
            variant="primary"
            disabled={busy}
            aria-busy={pending === target}
            onClick={() => {
              onStatusChange(target);
            }}
          >
            {pending === target ? <Spinner /> : null}
            {STATUS_ACTION_LABELS[target]}
          </Button>
        ))}
        {canCancel ? (
          <Button
            ref={cancelButtonRef}
            data-cancel-trigger=""
            variant="secondary"
            disabled={busy}
            aria-busy={pending === 'CANCELLED'}
            aria-haspopup="dialog"
            onClick={() => {
              setConfirmingCancel(true);
            }}
            className="text-red-700 dark:text-red-300"
          >
            {pending === 'CANCELLED' ? <Spinner /> : null}
            {STATUS_ACTION_LABELS.CANCELLED}
          </Button>
        ) : null}
      </div>
      {actions.canAssign ? (
        <p className="text-xs text-fg-muted">
          Picks the nearest available ambulance. Critical bookings get an ALS ambulance whenever one
          is available.
        </p>
      ) : null}
      {canCancel && confirmingCancel ? (
        <CancelDialog
          context={cancelContext}
          onKeep={dismissCancelDialog}
          onConfirm={confirmCancel}
        />
      ) : null}
    </div>
  );
}

/**
 * Confirmation before cancelling: a modal alert dialog that repeats the booking's identity so
 * the dispatcher can check it is the right one. "Keep booking" has the initial focus, Tab stays
 * inside, and Escape closes only this dialog (not the booking details behind it).
 */
function CancelDialog({
  context,
  onKeep,
  onConfirm,
}: {
  context: CancelContext | undefined;
  onKeep: () => void;
  onConfirm: () => void;
}) {
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    keepRef.current?.focus();
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    // Handled here and stopped, so the booking details dialog does not also react.
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onKeep();
      return;
    }
    if (event.key === 'Tab') {
      event.stopPropagation();
      const buttons = Array.from(dialogRef.current?.querySelectorAll('button') ?? []);
      const first = buttons[0];
      const last = buttons[buttons.length - 1];
      if (first === undefined || last === undefined) {
        return;
      }
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
  };

  return (
    <div className="fixed inset-0 z-50 grid place-items-center p-4">
      <div aria-hidden="true" className="absolute inset-0 bg-slate-950/50" onClick={onKeep} />
      <div
        ref={dialogRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        onKeyDown={onKeyDown}
        className="relative w-full max-w-md rounded-lg border border-line bg-surface p-5 shadow-2xl"
      >
        <h3 id={titleId} className="text-base font-semibold text-fg">
          {context === undefined ? 'Cancel this booking?' : `Cancel booking #${context.reference}?`}
        </h3>
        <div id={descriptionId} className="mt-2 space-y-3 text-sm text-fg-muted">
          {context === undefined ? null : (
            <dl className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-3 gap-y-1 rounded-md bg-surface-muted p-3">
              <dt>Patient</dt>
              <dd className="font-medium text-fg">{context.patientName}</dd>
              <dt>Priority</dt>
              <dd className="text-fg">{context.priority}</dd>
              <dt>Status</dt>
              <dd className="text-fg">{context.status}</dd>
              <dt>Destination</dt>
              <dd className="break-words text-fg">{context.destination}</dd>
              <dt>Ambulance</dt>
              <dd className="text-fg">
                {context.ambulance === null
                  ? 'Not assigned'
                  : `${context.ambulance} (will be released)`}
              </dd>
            </dl>
          )}
          <p>This cannot be undone.</p>
        </div>
        <div className="mt-5 flex flex-wrap-reverse justify-end gap-2">
          <Button ref={keepRef} onClick={onKeep}>
            Keep booking
          </Button>
          <Button variant="danger" onClick={onConfirm}>
            Confirm cancellation
          </Button>
        </div>
      </div>
    </div>
  );
}
