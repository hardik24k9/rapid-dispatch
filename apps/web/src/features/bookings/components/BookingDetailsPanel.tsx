import type { BookingDetailResponse, StatusUpdateTarget } from '@rapid-dispatch/contracts';
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';

import { Alert } from '../../../components/ui/Alert';
import { Button } from '../../../components/ui/Button';
import { Spinner } from '../../../components/ui/Spinner';
import { usePolling } from '../../../hooks/use-polling';
import { useApiClient } from '../../../lib/api/api-context';
import { describeApiError, isAbortedRequest, isApiError } from '../../../lib/api/errors';
import {
  PRIORITY_LABELS,
  STATUS_LABELS,
  formatCoordinates,
  formatDateTime,
  shortReference,
} from '../booking-presentation';
import { BookingActions, type PendingAction } from './BookingActions';
import { PriorityBadge, StatusBadge } from './BookingBadges';
import { StatusHistory } from './StatusHistory';

export interface BookingDetailsPanelProps {
  bookingId: string;
  onClose: () => void;
  /** Called after a change, or a conflict, so the board and fleet can refresh. */
  onChanged: () => void;
}

/** Keeps the newer of two versions, so a slow poll never overwrites a fresher action result. */
function newer(
  current: BookingDetailResponse | null,
  incoming: BookingDetailResponse,
): BookingDetailResponse {
  if (current !== null && Date.parse(current.updatedAt) > Date.parse(incoming.updatedAt)) {
    return current;
  }
  return incoming;
}

/**
 * Keeps Tab and Shift+Tab inside the dialog. When focus is on the first or last control it
 * wraps around; when it is on anything else that is not one of the dialog's controls (the
 * dialog container after an action button disappears, or an element outside the dialog), Tab
 * moves to the first control and Shift+Tab to the last. Between controls the browser's own
 * order is used.
 */
function trapTab(event: globalThis.KeyboardEvent, dialog: HTMLElement): void {
  const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE));
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (first === undefined || last === undefined) {
    event.preventDefault();
    dialog.focus();
    return;
  }
  const active = document.activeElement;
  const index = active instanceof HTMLElement ? focusable.indexOf(active) : -1;
  if (index === -1) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  } else if (event.shiftKey && index === 0) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && index === focusable.length - 1) {
    event.preventDefault();
    first.focus();
  }
}

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function BookingDetailsPanel({ bookingId, onClose, onChanged }: BookingDetailsPanelProps) {
  const client = useApiClient();
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  const [detail, setDetail] = useState<BookingDetailResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingAction>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  const load = useCallback(
    async (signal: AbortSignal): Promise<void> => {
      try {
        const loaded = await client.getBooking(bookingId, signal);
        setDetail((current) => newer(current, loaded));
        setLoadError(null);
      } catch (error) {
        if (!isAbortedRequest(error)) {
          setLoadError(describeApiError(error));
        }
      }
    },
    [client, bookingId],
  );
  const { refresh } = usePolling(load);

  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    closeRef.current?.focus();
    // Listen on the document, so Escape and the focus trap work wherever focus is while the
    // dialog is open: on a control, on the dialog container itself, or anywhere else.
    const onDocumentKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key === 'Tab' && panelRef.current !== null) {
        trapTab(event, panelRef.current);
      }
    };
    document.addEventListener('keydown', onDocumentKeyDown);
    return () => {
      document.removeEventListener('keydown', onDocumentKeyDown);
    };
  }, []);

  // An action button disappears once its action succeeds; keep focus inside the dialog.
  const status = detail?.status;
  useEffect(() => {
    const panel = panelRef.current;
    if (status !== undefined && panel !== null && !panel.contains(document.activeElement)) {
      panel.focus();
    }
  }, [status]);

  const runAction = async (
    action: Exclude<PendingAction, null>,
    call: () => Promise<BookingDetailResponse>,
  ): Promise<void> => {
    if (pending !== null) {
      return;
    }
    setPending(action);
    setActionError(null);
    setActionNotice(null);
    try {
      const updated = await call();
      setDetail((current) => newer(current, updated));
      setActionNotice(
        action === 'assign' && updated.ambulance !== null
          ? `Assigned ${updated.ambulance.vehicleNumber} (${updated.ambulance.type}). Status: ${STATUS_LABELS[updated.status]}.`
          : `Status updated to ${STATUS_LABELS[updated.status]}.`,
      );
      onChanged();
    } catch (error) {
      setActionError(describeApiError(error));
      // The booking or fleet changed underneath us: show the latest state everywhere.
      if (isApiError(error) && (error.isConflict || error.status === 404)) {
        void refresh();
        onChanged();
      }
    } finally {
      setPending(null);
    }
  };

  return (
    <div className="fixed inset-0 z-40 flex justify-end">
      <div aria-hidden="true" className="absolute inset-0 bg-slate-900/40" onClick={onClose} />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="relative flex h-full w-full max-w-xl flex-col bg-slate-50 shadow-xl focus:outline-none"
      >
        <header className="flex items-start justify-between gap-3 border-b border-slate-200 bg-white px-5 py-4">
          <div className="min-w-0">
            <h2 id={titleId} className="text-lg font-semibold text-slate-900">
              Booking #{shortReference(bookingId)}
            </h2>
            {detail === null ? null : (
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <PriorityBadge priority={detail.priority} />
                <StatusBadge status={detail.status} />
              </div>
            )}
          </div>
          <Button
            ref={closeRef}
            variant="ghost"
            size="sm"
            aria-label="Close booking details"
            onClick={onClose}
          >
            Close
          </Button>
        </header>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {loadError === null ? null : (
            <Alert
              tone="error"
              title="Details could not be loaded"
              action={
                <Button size="sm" onClick={() => void refresh()}>
                  Retry
                </Button>
              }
            >
              {loadError}
            </Alert>
          )}

          {detail === null ? (
            loadError === null ? (
              <p role="status" className="flex items-center gap-2 text-sm text-slate-600">
                <Spinner /> Loading booking details…
              </p>
            ) : null
          ) : (
            <>
              <Section title="Dispatch actions">
                <div className="space-y-3">
                  {actionError === null ? null : (
                    <Alert tone="error" title="Action not completed">
                      {actionError}
                    </Alert>
                  )}
                  {actionNotice === null ? null : <Alert tone="success">{actionNotice}</Alert>}
                  <BookingActions
                    key={detail.status}
                    status={detail.status}
                    pending={pending}
                    onAssign={() => {
                      void runAction('assign', () => client.assignBooking(bookingId));
                    }}
                    onStatusChange={(status: StatusUpdateTarget) => {
                      void runAction(status, () => client.updateBookingStatus(bookingId, status));
                    }}
                  />
                </div>
              </Section>

              <Section title="Booking">
                <DetailList
                  items={[
                    [
                      'Reference',
                      <span className="font-mono text-xs" key="id">
                        {detail.id}
                      </span>,
                    ],
                    ['Patient', detail.patientName],
                    ['Phone', detail.patientPhone],
                    ['Priority', PRIORITY_LABELS[detail.priority]],
                    ['Pickup', formatCoordinates(detail.pickupLatitude, detail.pickupLongitude)],
                    ['Destination', detail.destinationHospital],
                    ['Created', formatDateTime(detail.createdAt)],
                  ]}
                />
              </Section>

              <Section title="Assigned ambulance">
                {detail.ambulance === null ? (
                  <p className="text-sm text-slate-600">Not assigned yet.</p>
                ) : (
                  <DetailList
                    items={[
                      ['Vehicle', detail.ambulance.vehicleNumber],
                      ['Call sign', detail.ambulance.callSign ?? '—'],
                      ['Type', detail.ambulance.type],
                      [
                        'Assigned',
                        detail.assignedAt === null ? '—' : formatDateTime(detail.assignedAt),
                      ],
                    ]}
                  />
                )}
              </Section>

              <Section title="Status history">
                <StatusHistory entries={detail.statusHistory} />
                <div className="mt-4 border-t border-slate-200 pt-3">
                  <DetailList
                    items={[
                      [
                        'Assigned at',
                        detail.assignedAt === null ? '—' : formatDateTime(detail.assignedAt),
                      ],
                      [
                        'Completed at',
                        detail.completedAt === null ? '—' : formatDateTime(detail.completedAt),
                      ],
                      [
                        'Cancelled at',
                        detail.cancelledAt === null ? '—' : formatDateTime(detail.cancelledAt),
                      ],
                      ['Last updated', formatDateTime(detail.updatedAt)],
                    ]}
                  />
                </div>
              </Section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="rounded-lg border border-slate-200 bg-white p-4">
      <h3 id={id} className="mb-3 text-sm font-semibold tracking-wide text-slate-500 uppercase">
        {title}
      </h3>
      {children}
    </section>
  );
}

function DetailList({ items }: { items: readonly (readonly [string, ReactNode])[] }) {
  return (
    <dl className="grid grid-cols-[8rem_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm">
      {items.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-slate-500">{label}</dt>
          <dd className="break-words text-slate-900">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
