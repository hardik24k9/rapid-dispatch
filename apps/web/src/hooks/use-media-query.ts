import { useCallback, useSyncExternalStore } from 'react';

/** Matches the dashboard's two-column layout (Tailwind's `lg` breakpoint, 64rem). */
export const WIDE_LAYOUT_QUERY = '(min-width: 64rem)';

function canMatch(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function';
}

/**
 * Whether a CSS media query currently matches, kept up to date as the viewport changes.
 * Environments without `matchMedia` (such as some test runners) report false.
 */
export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (!canMatch()) {
        return () => undefined;
      }
      const list = window.matchMedia(query);
      list.addEventListener('change', onChange);
      return () => {
        list.removeEventListener('change', onChange);
      };
    },
    [query],
  );
  const getSnapshot = useCallback(() => canMatch() && window.matchMedia(query).matches, [query]);
  return useSyncExternalStore(subscribe, getSnapshot, () => false);
}
