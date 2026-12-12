import type { ReactNode } from 'react';

import { AnimatedNumber } from './AnimatedNumber';
import { cx } from './cx';

export type StatEmphasis = 'urgent' | 'critical' | 'success' | undefined;

const EMPHASIS = {
  none: { box: 'border-line bg-surface', value: 'text-fg' },
  urgent: {
    box: 'border-amber-300 bg-amber-50 dark:border-amber-400/40 dark:bg-amber-400/10',
    value: 'text-amber-900 dark:text-amber-200',
  },
  critical: {
    box: 'border-red-300 bg-red-50 dark:border-red-400/40 dark:bg-red-500/10',
    value: 'text-red-800 dark:text-red-200',
  },
  success: {
    box: 'border-line bg-surface',
    value: 'text-emerald-800 dark:text-emerald-300',
  },
} as const;

/** A count, or "part / whole" such as available / total ambulances. */
export type StatValue = number | { part: number; whole: number } | undefined;

function StatNumber({ value }: { value: StatValue }) {
  if (value === undefined) {
    return <>—</>;
  }
  if (typeof value === 'number') {
    return <AnimatedNumber value={value} />;
  }
  return (
    <>
      <AnimatedNumber value={value.part} />
      <span className="text-fg-subtle"> / </span>
      <AnimatedNumber value={value.whole} />
    </>
  );
}

/**
 * A KPI tile: label, value and an optional note, inside a description list. With `onActivate`
 * the whole tile becomes a real button (keyboard and screen-reader operable) that says where it
 * leads in `actionLabel`.
 */
export function Stat({
  label,
  value,
  note,
  emphasis,
  icon,
  onActivate,
  actionLabel,
  current,
  stale = false,
}: {
  label: string;
  value: StatValue;
  /** Qualifies the value, for example when it is counted among shown bookings only. */
  note?: string | undefined;
  emphasis?: StatEmphasis;
  icon?: ReactNode;
  onActivate?: () => void;
  /** Visible hint for interactive tiles, such as "View in Fleet". */
  actionLabel?: string;
  /**
   * For shortcut tiles that narrow a list: whether that list is currently narrowed this way.
   * Leave undefined for tiles that are plain links.
   */
  current?: boolean | undefined;
  /** The value is the last known one and could not be refreshed: shown muted, with the note. */
  stale?: boolean;
}) {
  const style = EMPHASIS[emphasis ?? 'none'];
  const body = (
    <>
      <dt className="flex items-center gap-1.5 text-xs font-semibold text-fg-muted">
        {icon}
        {label}
      </dt>
      <dd
        className={cx(
          'mt-1 text-2xl leading-8 font-semibold sm:text-[1.75rem]',
          style.value,
          stale && 'opacity-60',
        )}
      >
        <StatNumber value={value} />
      </dd>
      {note === undefined ? null : (
        <dd
          className={cx(
            'mt-0.5 text-xs',
            stale ? 'font-medium text-amber-800 dark:text-amber-300' : 'text-fg-muted',
          )}
        >
          {note}
        </dd>
      )}
    </>
  );
  const box = cx(
    'group relative rounded-lg border px-4 py-3 shadow-sm',
    style.box,
    current === true && 'ring-2 ring-sky-600 ring-offset-1 ring-offset-canvas dark:ring-sky-400',
  );
  return (
    <div className={box}>
      {body}
      {onActivate === undefined ? null : (
        // A description-list group may only hold dt/dd, so the button lives in its own dd. It
        // covers the tile, making the whole card the click target.
        <dd>
          <button
            type="button"
            onClick={onActivate}
            aria-pressed={current}
            className={cx(
              'absolute inset-0 flex items-end justify-end rounded-lg p-3 text-xs font-semibold',
              'text-fg-subtle group-hover:text-sky-700 dark:group-hover:text-sky-300',
              'hover:bg-sky-500/5 motion-safe:transition-colors',
              'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus',
            )}
          >
            <span>
              {actionLabel}
              <span className="sr-only">: {label}</span>
              <span aria-hidden="true"> →</span>
            </span>
          </button>
        </dd>
      )}
    </div>
  );
}
