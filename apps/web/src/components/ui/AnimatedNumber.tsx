import { useEffect, useState } from 'react';

const DURATION_MS = 320;

function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function canAnimate(): boolean {
  return !prefersReducedMotion() && typeof window.requestAnimationFrame === 'function';
}

interface Counter {
  /** The value being counted to. */
  target: number;
  /** Where the current count started. */
  from: number;
  /** The value on screen. */
  value: number;
}

/**
 * The number to display while `target` changes: it counts from the value on screen to the new
 * one over about 320 ms (ease-out). Unchanged values, the first value and reduced-motion
 * settings show the target immediately, so polling never replays an animation.
 */
function useAnimatedNumber(target: number): number {
  const [counter, setCounter] = useState<Counter>({ target, from: target, value: target });

  // A new target is picked up during render, so the very first frame already starts from the
  // value on screen (no flash of the final value before the count begins).
  let current = counter;
  if (counter.target !== target) {
    current = canAnimate()
      ? { target, from: counter.value, value: counter.value }
      : { target, from: target, value: target };
    setCounter(current);
  }

  const { from } = current;
  useEffect(() => {
    if (from === target || !canAnimate()) {
      return undefined;
    }
    let handle = 0;
    const start = performance.now();
    const step = (now: number): void => {
      const progress = Math.min(1, (now - start) / DURATION_MS);
      const value = Math.round(from + (target - from) * (1 - (1 - progress) ** 3));
      setCounter((latest) => (latest.target === target ? { ...latest, value } : latest));
      if (progress < 1) {
        handle = window.requestAnimationFrame(step);
      }
    };
    handle = window.requestAnimationFrame(step);
    return () => {
      window.cancelAnimationFrame(handle);
    };
  }, [from, target]);

  return current.value;
}

/**
 * A number that counts to new values. Screen readers only ever get the final value: while the
 * count runs, the moving digits are hidden from them and the target is provided separately.
 */
export function AnimatedNumber({ value }: { value: number }) {
  const shown = useAnimatedNumber(value);
  if (shown === value) {
    return <span className="tabular-nums">{value}</span>;
  }
  return (
    <>
      <span aria-hidden="true" className="tabular-nums">
        {shown}
      </span>
      <span className="sr-only">{value}</span>
    </>
  );
}
