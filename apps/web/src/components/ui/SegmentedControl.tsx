import { useId } from 'react';

import { cx } from './cx';

/**
 * A compact single-choice control built from native radio buttons, so arrow keys, form
 * semantics and screen readers work without extra code. Used for the board and fleet filters.
 */
export function SegmentedControl<T extends string>({
  legend,
  options,
  value,
  onChange,
  className,
}: {
  /** Accessible group name (visually hidden). */
  legend: string;
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  className?: string;
}) {
  const name = useId();
  return (
    <fieldset className={cx('min-w-0', className)}>
      <legend className="sr-only">{legend}</legend>
      <div className="inline-flex max-w-full rounded-md bg-surface-strong p-1 ring-1 ring-line">
        {options.map((option) => (
          <label
            key={option.value}
            className={cx(
              'cursor-pointer rounded px-3 py-1 text-sm font-medium whitespace-nowrap pointer-coarse:py-2',
              'has-focus-visible:outline-2 has-focus-visible:outline-focus',
              'motion-safe:transition-colors',
              value === option.value
                ? 'bg-surface text-fg shadow-sm ring-1 ring-line'
                : 'text-fg-muted hover:text-fg',
            )}
          >
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={value === option.value}
              onChange={() => {
                onChange(option.value);
              }}
              className="sr-only"
            />
            {option.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
