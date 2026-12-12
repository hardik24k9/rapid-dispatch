import type { AmbulanceResponse } from '@rapid-dispatch/contracts';
import { useMemo } from 'react';

import { Alert } from '../../components/ui/Alert';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { cx } from '../../components/ui/cx';
import { EmptyState } from '../../components/ui/EmptyState';
import { Spinner } from '../../components/ui/Spinner';
import { formatCoordinates } from '../bookings/booking-presentation';
import { sortFleet, summarizeFleet } from './fleet';

export interface FleetPanelProps {
  ambulances: readonly AmbulanceResponse[] | null;
  error: string | null;
  onRetry: () => void;
}

export function FleetPanel({ ambulances, error, onRetry }: FleetPanelProps) {
  const sorted = useMemo(() => (ambulances === null ? null : sortFleet(ambulances)), [ambulances]);
  const summary = useMemo(
    () => (ambulances === null ? null : summarizeFleet(ambulances)),
    [ambulances],
  );

  return (
    <div className="space-y-3">
      {summary === null ? null : (
        <p className="text-sm text-slate-700">
          <span className="font-semibold text-emerald-800">{summary.available} available</span>
          {' · '}
          <span className="font-semibold text-amber-800">{summary.busy} busy</span>
          {' · '}
          {summary.total} total
        </p>
      )}

      {error === null ? null : (
        <Alert
          tone="error"
          title="Fleet could not be refreshed"
          action={
            <Button size="sm" onClick={onRetry}>
              Retry
            </Button>
          }
        >
          {error}
          {sorted === null ? null : ' Showing the last fleet status received.'}
        </Alert>
      )}

      {sorted === null ? (
        error === null ? (
          <p role="status" className="flex items-center gap-2 text-sm text-slate-600">
            <Spinner /> Loading fleet…
          </p>
        ) : null
      ) : sorted.length === 0 ? (
        <EmptyState title="No ambulances registered">
          Seed the database to add demo vehicles.
        </EmptyState>
      ) : (
        <ul
          className="divide-y divide-slate-200 rounded-md border border-slate-200"
          aria-label="Ambulances"
        >
          {sorted.map((ambulance) => {
            const available = ambulance.status === 'AVAILABLE';
            return (
              <li
                key={ambulance.id}
                className={cx(
                  'flex items-center gap-3 border-l-4 px-3 py-2.5',
                  available ? 'border-l-emerald-600 bg-white' : 'border-l-amber-500 bg-slate-50',
                )}
              >
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-slate-900">{ambulance.vehicleNumber}</span>
                    <Badge tone={ambulance.type === 'ALS' ? 'info' : 'neutral'}>
                      {ambulance.type}
                    </Badge>
                  </p>
                  <p className="mt-0.5 truncate text-xs text-slate-600">
                    <span className="sr-only">Call sign: </span>
                    {ambulance.callSign ?? 'No call sign'}
                    <span aria-hidden="true"> · </span>
                    <span className="sr-only">, location: </span>
                    <span className="tabular-nums">
                      {formatCoordinates(ambulance.latitude, ambulance.longitude)}
                    </span>
                  </p>
                </div>
                <span
                  className={cx(
                    'inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold',
                    available ? 'bg-emerald-50 text-emerald-800' : 'bg-amber-100 text-amber-900',
                  )}
                >
                  <span
                    aria-hidden="true"
                    className={cx(
                      'h-2 w-2 rounded-full',
                      available ? 'bg-emerald-600' : 'bg-amber-500',
                    )}
                  />
                  {available ? 'Available' : 'Busy'}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
