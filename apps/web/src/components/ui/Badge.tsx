import type { ReactNode } from 'react';

import { cx } from './cx';

export type Tone = 'critical' | 'urgent' | 'neutral' | 'info' | 'progress' | 'success' | 'muted';

const TONES: Record<Tone, string> = {
  critical: 'bg-red-700 text-white ring-red-800',
  urgent: 'bg-amber-100 text-amber-900 ring-amber-300',
  neutral: 'bg-slate-100 text-slate-700 ring-slate-300',
  info: 'bg-sky-50 text-sky-800 ring-sky-300',
  progress: 'bg-indigo-50 text-indigo-800 ring-indigo-300',
  success: 'bg-emerald-50 text-emerald-800 ring-emerald-300',
  muted: 'bg-slate-50 text-slate-500 ring-slate-200',
};

export function Badge({
  tone,
  children,
  className,
}: {
  tone: Tone;
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={cx(
        'inline-flex items-center rounded px-2 py-0.5 text-xs font-semibold tracking-wide uppercase ring-1 ring-inset',
        TONES[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}
