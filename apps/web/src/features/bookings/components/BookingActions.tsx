import type { BookingStatus, StatusUpdateTarget } from '@rapid-dispatch/contracts';
import { useState } from 'react';

import { Button } from '../../../components/ui/Button';
import { Spinner } from '../../../components/ui/Spinner';
import { getBookingActions, STATUS_ACTION_LABELS } from '../booking-actions';
import { STATUS_LABELS } from '../booking-presentation';

/** Which action is in progress: 'assign' or a target status. */
export type PendingAction = 'assign' | StatusUpdateTarget | null;

export interface BookingActionsProps {
  status: BookingStatus;
  pending: PendingAction;
  onAssign: () => void;
  onStatusChange: (status: StatusUpdateTarget) => void;
}

/**
 * Buttons for the actions the shared transition map allows from `status`. Cancelling asks for
 * confirmation in place, because it cannot be undone.
 */
export function BookingActions({ status, pending, onAssign, onStatusChange }: BookingActionsProps) {
  const actions = getBookingActions(status);
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const busy = pending !== null;

  if (actions.isTerminal) {
    return (
      <p className="text-sm text-slate-600">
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
        {canCancel && !confirmingCancel ? (
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => {
              setConfirmingCancel(true);
            }}
          >
            {STATUS_ACTION_LABELS.CANCELLED}
          </Button>
        ) : null}
      </div>
      {canCancel && confirmingCancel ? (
        <div
          role="group"
          aria-label="Confirm cancellation"
          className="flex flex-wrap items-center gap-2 rounded-md border border-red-200 bg-red-50 p-3"
        >
          <p className="mr-auto text-sm text-red-900">
            Cancel this booking? This cannot be undone.
          </p>
          <Button
            variant="danger"
            size="sm"
            disabled={busy}
            aria-busy={pending === 'CANCELLED'}
            onClick={() => {
              onStatusChange('CANCELLED');
            }}
          >
            {pending === 'CANCELLED' ? <Spinner /> : null}
            Confirm cancellation
          </Button>
          <Button
            size="sm"
            disabled={busy}
            onClick={() => {
              setConfirmingCancel(false);
            }}
          >
            Keep booking
          </Button>
        </div>
      ) : null}
    </div>
  );
}
