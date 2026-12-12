import type { ReactNode } from 'react';

import { cx } from './cx';

export type Tone =
  'critical' | 'urgent' | 'pending' | 'neutral' | 'info' | 'progress' | 'success' | 'muted';

const TONES: Record<Tone, string> = {
  critical: 'bg-red-700 text-white ring-red-800 dark:bg-red-600 dark:ring-red-500',
  urgent:
    'bg-amber-100 text-amber-900 ring-amber-400 dark:bg-amber-400/15 dark:text-amber-200 dark:ring-amber-400/50',
  pending:
    'bg-orange-50 text-orange-800 ring-orange-300 dark:bg-orange-400/15 dark:text-orange-200 dark:ring-orange-400/45',
  neutral: 'bg-surface-strong text-fg-muted ring-line-strong',
  info: 'bg-sky-50 text-sky-800 ring-sky-300 dark:bg-sky-400/15 dark:text-sky-200 dark:ring-sky-400/45',
  progress:
    'bg-indigo-50 text-indigo-800 ring-indigo-300 dark:bg-indigo-400/15 dark:text-indigo-200 dark:ring-indigo-400/45',
  success:
    'bg-emerald-50 text-emerald-800 ring-emerald-300 dark:bg-emerald-400/15 dark:text-emerald-200 dark:ring-emerald-400/45',
  muted: 'bg-surface-muted text-fg-muted ring-line',
};

const DOTS: Record<Tone, string> = {
  critical: 'bg-white',
  urgent: 'bg-amber-500 dark:bg-amber-300',
  pending: 'bg-orange-500 dark:bg-orange-300',
  neutral: 'bg-fg-subtle',
  info: 'bg-sky-600 dark:bg-sky-300',
  progress: 'bg-indigo-600 dark:bg-indigo-300',
  success: 'bg-emerald-600 dark:bg-emerald-300',
  muted: 'bg-fg-subtle',
};

/**
 * Two shapes keep the two kinds of label apart at a glance: `tag` (square, upper case) for
 * classifications such as priority or vehicle type, and `pill` (rounded, with a dot) for states
 * such as booking status or availability.
 */
export function Badge({
  tone,
  shape = 'tag',
  children,
  className,
}: {
  tone: Tone;
  shape?: 'tag' | 'pill';
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={cx(
        'inline-flex items-center font-semibold whitespace-nowrap ring-1 ring-inset',
        shape === 'tag'
          ? 'rounded px-1.5 py-0.5 text-xs leading-4 tracking-wide uppercase'
          : 'gap-1.5 rounded-full px-2 py-0.5 text-xs',
        TONES[tone],
        className,
      )}
    >
      {shape === 'pill' ? (
        <span aria-hidden="true" className={cx('h-1.5 w-1.5 rounded-full', DOTS[tone])} />
      ) : null}
      {children}
    </span>
  );
}
