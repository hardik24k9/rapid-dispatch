import { useCallback, useEffect, useState } from 'react';

export type Theme = 'light' | 'dark';

/** Must match the key read by public/theme-init.js. */
export const THEME_STORAGE_KEY = 'rapid-dispatch:theme';
const SWITCH_TRANSITION_MS = 250;

function readStoredTheme(): Theme | null {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    return stored === 'light' || stored === 'dark' ? stored : null;
  } catch {
    // Storage can be unavailable (privacy modes, sandboxed frames); fall back to the system.
    return null;
  }
}

function systemTheme(): Theme {
  return typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-color-scheme: dark)').matches
    ? 'dark'
    : 'light';
}

function applyTheme(theme: Theme): void {
  document.documentElement.classList.toggle('dark', theme === 'dark');
}

/**
 * The colour theme. /theme-init.js applies the initial theme before the first paint; this hook
 * reads it back, follows system changes until the dispatcher makes an explicit choice, and
 * saves that choice (the only thing the dashboard ever stores in the browser).
 */
export function useTheme(): { theme: Theme; toggleTheme: () => void } {
  const [theme, setTheme] = useState<Theme>(() =>
    document.documentElement.classList.contains('dark') ? 'dark' : 'light',
  );

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') {
      return undefined;
    }
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (): void => {
      if (readStoredTheme() === null) {
        const next = systemTheme();
        applyTheme(next);
        setTheme(next);
      }
    };
    media.addEventListener('change', onChange);
    return () => {
      media.removeEventListener('change', onChange);
    };
  }, []);

  const toggleTheme = useCallback(() => {
    const next: Theme = document.documentElement.classList.contains('dark') ? 'light' : 'dark';
    const root = document.documentElement;
    root.classList.add('theme-switching');
    applyTheme(next);
    setTheme(next);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // Not persisted; the choice still applies for this visit.
    }
    window.setTimeout(() => {
      root.classList.remove('theme-switching');
    }, SWITCH_TRANSITION_MS);
  }, []);

  return { theme, toggleTheme };
}
