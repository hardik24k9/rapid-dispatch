import type { AmbulanceResponse } from '@rapid-dispatch/contracts';
import { useState } from 'react';

import { Badge } from '../../../components/ui/Badge';
import { Button } from '../../../components/ui/Button';
import { Spinner } from '../../../components/ui/Spinner';
import type { AssignmentOption } from '../../ambulances/fleet';
import type { PendingAction } from './BookingActions';

const INITIAL_CHOICES = 5;

/**
 * The available vehicles for a booking, nearest first, each with its own Assign button.
 * Vehicles the API would refuse (a BLS for a critical booking while an ALS is available) are
 * listed with the reason and cannot be chosen.
 */
export function AmbulanceChooser({
  options,
  pending,
  onChoose,
}: {
  options: readonly AssignmentOption<AmbulanceResponse>[];
  pending: PendingAction;
  onChoose: (ambulanceId: string) => void;
}) {
  const [showAll, setShowAll] = useState(false);
  const eligible = options.filter((option) => option.unavailableReason === null).length;
  const visible = showAll ? options : options.slice(0, INITIAL_CHOICES);
  const busy = pending !== null;
  return (
    <div>
      <p className="mb-2 text-xs text-fg-muted">
        {eligible} eligible, nearest first. Distances are straight-line from the pickup point.
      </p>
      {options.length === 0 ? (
        <p className="rounded-md border border-line px-3 py-2 text-sm text-fg-muted">
          No ambulance is available right now.
        </p>
      ) : (
        <ul
          className="divide-y divide-line overflow-hidden rounded-md border border-line"
          aria-label="Available ambulances"
        >
          {visible.map(({ ambulance, distanceKm, unavailableReason }) => {
            const choosing = pending === `assign:${ambulance.id}`;
            return (
              <li key={ambulance.id} className="flex items-center gap-3 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span className="text-sm font-semibold text-fg">{ambulance.vehicleNumber}</span>
                    <Badge tone={ambulance.type === 'ALS' ? 'info' : 'neutral'}>
                      {ambulance.type}
                    </Badge>
                  </p>
                  <p className="text-xs text-fg-muted">
                    {ambulance.callSign ?? 'No call sign'} ·{' '}
                    <span className="tabular-nums">{distanceKm.toFixed(1)} km</span>
                    <span className="sr-only"> from the pickup point</span>
                  </p>
                  {unavailableReason === null ? null : (
                    <p className="text-xs text-amber-800 dark:text-amber-300">
                      {unavailableReason}
                    </p>
                  )}
                </div>
                <Button
                  size="sm"
                  disabled={busy || unavailableReason !== null}
                  aria-busy={choosing}
                  aria-label={`Assign ${ambulance.vehicleNumber}`}
                  onClick={() => {
                    onChoose(ambulance.id);
                  }}
                >
                  {choosing ? <Spinner /> : null}
                  Assign
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      {options.length > INITIAL_CHOICES ? (
        <div className="mt-2">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setShowAll((current) => !current);
            }}
          >
            {showAll ? 'Show nearest only' : `Show all ${String(options.length)}`}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
