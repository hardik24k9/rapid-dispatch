import type {
  AmbulanceResponse,
  BookingDetailResponse,
  StatusUpdateTarget,
} from '@rapid-dispatch/contracts';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';

import { Alert } from '../../../components/ui/Alert';
import { Button } from '../../../components/ui/Button';
import { CloseIcon } from '../../../components/ui/icons';
import { Spinner } from '../../../components/ui/Spinner';
import { usePolling } from '../../../hooks/use-polling';
import { useApiClient } from '../../../lib/api/api-context';
import { describeApiError, isAbortedRequest, isApiError } from '../../../lib/api/errors';
import { assignmentOptions } from '../../ambulances/fleet';
import {
  PRIORITY_LABELS,
  STATUS_LABELS,
  formatCoordinates,
  formatDateTime,
  shortReference,
} from '../booking-presentation';
import { AmbulanceChooser } from './AmbulanceChooser';
import { BookingActions, type PendingAction } from './BookingActions';
import { PriorityBadge, StatusBadge } from './BookingBadges';
import { StatusHistory } from './StatusHistory';

export interface BookingDetailsPanelProps {
  bookingId: string;
  onClose: () => void;
  /** Called after a change, or a conflict, so the board and fleet can refresh. */
  onChanged: () => void;
  /**
   * The live fleet, for choosing an ambulance by hand during assignment. Without it only
   * automatic assignment is offered.
   */
  ambulances?: readonly AmbulanceResponse[] | null;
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

export function BookingDetailsPanel({
  bookingId,
  onClose,
  onChanged,
  ambulances = null,
}: BookingDetailsPanelProps) {
  const client = useApiClient();
  const titleId = useId();
  const actionsTitleId = useId();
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

  // Where focus goes once a failed cancellation request has finished (see runAction):
  // - 'cancel-trigger': the booking is unchanged, so the enabled Cancel button is useful again;
  // - 'dialog': the booking changed elsewhere (409/404) and is being reloaded, which can remove
  //   the Cancel button at any moment, so focus stays on the dialog itself.
  const focusAfterActionRef = useRef<'cancel-trigger' | 'dialog' | null>(null);
  useEffect(() => {
    if (pending !== null || focusAfterActionRef.current === null) {
      return;
    }
    const target = focusAfterActionRef.current;
    focusAfterActionRef.current = null;
    const panel = panelRef.current;
    const trigger =
      target === 'cancel-trigger'
        ? panel?.querySelector<HTMLButtonElement>('[data-cancel-trigger]')
        : null;
    // Never focus a disabled or removed control: fall back to the dialog itself.
    if (trigger !== null && trigger !== undefined && !trigger.disabled) {
      trigger.focus();
    } else {
      panel?.focus();
    }
  }, [pending]);

  const options = useMemo(
    () =>
      detail === null || ambulances === null || detail.status !== 'REQUESTED'
        ? null
        : assignmentOptions(ambulances, detail),
    [ambulances, detail],
  );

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
    if (action === 'CANCELLED') {
      // The confirmation dialog has closed and the Cancel button is about to be disabled: hold
      // focus on the booking details dialog, which stays put whatever the outcome.
      panelRef.current?.focus();
    }
    try {
      const updated = await call();
      setDetail((current) => newer(current, updated));
      setActionNotice(
        action.startsWith('assign') && updated.ambulance !== null
          ? `Assigned ${updated.ambulance.vehicleNumber} (${updated.ambulance.type}). Status: ${STATUS_LABELS[updated.status]}.`
          : `Status updated to ${STATUS_LABELS[updated.status]}.`,
      );
      onChanged();
    } catch (error) {
      setActionError(describeApiError(error));
      const changedElsewhere = isApiError(error) && (error.isConflict || error.status === 404);
      if (action === 'CANCELLED') {
        // A conflict means the booking changed elsewhere and is about to be reloaded (possibly
        // without a Cancel button), so stay on the dialog; otherwise return to the button.
        focusAfterActionRef.current = changedElsewhere ? 'dialog' : 'cancel-trigger';
      }
      // The booking or fleet changed underneath us: show the latest state everywhere.
      if (changedElsewhere) {
        void refresh();
        onChanged();
      }
    } finally {
      setPending(null);
    }
  };

  return (
    <div className="fixed inset-0 z-40 flex justify-end">
      <div aria-hidden="true" className="absolute inset-0 bg-slate-950/60" onClick={onClose} />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="relative flex h-full w-full max-w-xl flex-col bg-surface-muted shadow-2xl focus:outline-none sm:border-l sm:border-line"
      >
        {/*
          Fixed at the top: who and what this booking is, and what can be done next. Everything
          else scrolls below in a single area.
        */}
        <header className="shrink-0 border-b border-line bg-surface shadow-sm">
          <div className="flex items-start justify-between gap-3 px-4 pt-3 sm:px-5 sm:pt-4">
            <div className="min-w-0">
              <h2 id={titleId} className="text-lg leading-7 font-semibold text-fg">
                Booking #{shortReference(bookingId)}
              </h2>
              {detail === null ? null : (
                <>
                  <p className="truncate text-sm text-fg-muted">
                    {detail.patientName}
                    <span aria-hidden="true"> · </span>
                    <span className="sr-only">, to </span>
                    {detail.destinationHospital}
                  </p>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <PriorityBadge priority={detail.priority} />
                    <StatusBadge status={detail.status} />
                    {detail.ambulance === null ? null : (
                      <span className="text-xs font-medium text-fg-muted">
                        {detail.ambulance.vehicleNumber} · {detail.ambulance.type}
                      </span>
                    )}
                  </div>
                </>
              )}
            </div>
            <Button
              ref={closeRef}
              variant="ghost"
              size="sm"
              aria-label="Close booking details"
              onClick={onClose}
              className="-mr-1 px-2"
            >
              <CloseIcon className="h-5 w-5" />
              <span className="max-sm:sr-only">Close</span>
            </Button>
          </div>

          {detail === null ? (
            <div className="pb-3" />
          ) : (
            <section
              aria-labelledby={actionsTitleId}
              className="space-y-3 px-4 pt-3 pb-3 sm:px-5 sm:pb-4"
            >
              <h3 id={actionsTitleId} className="sr-only">
                Dispatch actions
              </h3>
              {/* Always mounted, so results added later are announced reliably. */}
              <div aria-live="polite" className="empty:hidden">
                {actionError === null ? null : (
                  <Alert tone="error" title="Action not completed">
                    {actionError}
                  </Alert>
                )}
                {actionNotice === null ? null : <Alert tone="success">{actionNotice}</Alert>}
              </div>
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
                cancelContext={{
                  reference: shortReference(detail.id),
                  patientName: detail.patientName,
                  priority: PRIORITY_LABELS[detail.priority],
                  status: STATUS_LABELS[detail.status],
                  destination: detail.destinationHospital,
                  ambulance:
                    detail.ambulance === null
                      ? null
                      : `${detail.ambulance.vehicleNumber} (${detail.ambulance.type})`,
                }}
              />
            </section>
          )}
        </header>

        {/* The one scrolling area; focusable so keyboard users can scroll it too. */}
        <div
          role="region"
          aria-label="Booking information"
          tabIndex={0}
          className="scroll-area min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 py-4 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus sm:space-y-4 sm:px-5"
        >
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
              <p
                role="status"
                className="flex items-center justify-center gap-2 py-10 text-sm text-fg-muted"
              >
                <Spinner /> Loading booking details…
              </p>
            ) : null
          ) : (
            <>
              {options === null ? null : (
                <Section title="Choose an ambulance">
                  <AmbulanceChooser
                    options={options}
                    pending={pending}
                    onChoose={(ambulanceId) => {
                      void runAction(`assign:${ambulanceId}`, () =>
                        client.assignBooking(bookingId, ambulanceId),
                      );
                    }}
                  />
                </Section>
              )}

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
                  <p className="text-sm text-fg-muted">Not assigned yet.</p>
                ) : (
                  <DetailList
                    items={[
                      ['Vehicle', detail.ambulance.vehicleNumber],
                      ['Call sign', detail.ambulance.callSign ?? '—'],
                      [
                        'Type',
                        detail.ambulance.type === 'ALS'
                          ? 'ALS (Advanced Life Support)'
                          : 'BLS (Basic Life Support)',
                      ],
                    ]}
                  />
                )}
              </Section>

              <Section title="Status history">
                <StatusHistory entries={detail.statusHistory} />
                <div className="mt-4 border-t border-line pt-3">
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
    <section
      aria-labelledby={id}
      className="rounded-lg border border-line bg-surface p-4 shadow-sm"
    >
      <h3 id={id} className="mb-3 text-sm font-semibold text-fg">
        {title}
      </h3>
      {children}
    </section>
  );
}

function DetailList({ items }: { items: readonly (readonly [string, ReactNode])[] }) {
  return (
    <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm sm:grid-cols-[8rem_minmax(0,1fr)]">
      {items.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-fg-subtle">{label}</dt>
          <dd className="min-w-0 break-words text-fg">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
