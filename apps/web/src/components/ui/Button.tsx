import type { ComponentProps } from 'react';

import { cx } from './cx';

export type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'ghost';
export type ButtonSize = 'sm' | 'md';

const VARIANTS: Record<ButtonVariant, string> = {
  primary:
    'bg-sky-700 text-white shadow-sm hover:bg-sky-800 active:bg-sky-900 focus-visible:outline-focus dark:hover:bg-sky-600 dark:active:bg-sky-800',
  secondary:
    'bg-surface text-fg shadow-sm ring-1 ring-inset ring-line-strong hover:bg-surface-muted hover:ring-fg-subtle active:bg-surface-strong focus-visible:outline-focus',
  danger:
    'bg-red-700 text-white shadow-sm hover:bg-red-800 active:bg-red-900 focus-visible:outline-red-700 dark:bg-red-600 dark:hover:bg-red-500 dark:focus-visible:outline-red-400',
  ghost:
    'text-fg-muted hover:bg-surface-strong active:bg-surface-strong focus-visible:outline-focus',
};

// Touch screens get taller targets (at least 40px); fine pointers keep the compact size.
const SIZES: Record<ButtonSize, string> = {
  sm: 'h-8 px-3 text-sm pointer-coarse:h-10',
  md: 'h-10 px-4 text-sm pointer-coarse:h-11',
};

/**
 * Class names for anything that should look like a button, including links (for example a
 * "jump to" link styled as a button).
 */
export function buttonClasses(variant: ButtonVariant, size: ButtonSize, className?: string) {
  return cx(
    'inline-flex items-center justify-center gap-2 rounded-md font-semibold whitespace-nowrap',
    'motion-safe:transition-colors motion-safe:duration-150',
    'focus-visible:outline-2 focus-visible:outline-offset-2',
    'disabled:cursor-not-allowed disabled:opacity-55 disabled:shadow-none',
    VARIANTS[variant],
    SIZES[size],
    className,
  );
}

export interface ButtonProps extends ComponentProps<'button'> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

export function Button({
  variant = 'secondary',
  size = 'md',
  type = 'button',
  className,
  ...props
}: ButtonProps) {
  return <button type={type} className={buttonClasses(variant, size, className)} {...props} />;
}
