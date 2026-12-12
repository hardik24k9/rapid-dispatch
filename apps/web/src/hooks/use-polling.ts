import { useCallback, useEffect, useRef } from 'react';

export const DEFAULT_POLL_INTERVAL_MS = 5_000;

/** A polling task. It should handle its own errors; anything it throws is swallowed. */
export type PollingTask = (signal: AbortSignal) => Promise<void>;

export interface UsePollingOptions {
  /** Time between runs. Defaults to five seconds. */
  intervalMs?: number;
  /** When false, nothing runs and refresh() does nothing. Defaults to true. */
  enabled?: boolean;
}

export interface PollingControls {
  /**
   * Runs the task now. If a run is already in progress, one more run is queued to start when it
   * finishes, so the result reflects any change made just before calling, and runs never overlap.
   */
  refresh: () => Promise<void>;
}

/**
 * Runs `task` immediately and then every `intervalMs` while the tab is visible.
 *
 * - Pauses while the document is hidden and runs again as soon as it becomes visible.
 * - Never starts a run while another is in progress; a tick that would overlap is skipped.
 * - On unmount (or when disabled) clears the interval, removes the visibility listener and
 *   aborts the run in progress through its AbortSignal.
 */
export function usePolling(task: PollingTask, options: UsePollingOptions = {}): PollingControls {
  const { intervalMs = DEFAULT_POLL_INTERVAL_MS, enabled = true } = options;

  const taskRef = useRef(task);
  const activeRef = useRef(false);
  const inFlightRef = useRef<Promise<void> | null>(null);
  const queuedRef = useRef<Promise<void> | null>(null);
  const controllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    taskRef.current = task;
  }, [task]);

  const runOnce = useCallback((): Promise<void> => {
    if (!activeRef.current) {
      return Promise.resolve();
    }
    const current = inFlightRef.current;
    if (current !== null) {
      return current;
    }
    const controller = new AbortController();
    controllerRef.current = controller;
    // Started on a microtask so that even a task that throws synchronously is contained.
    const run: Promise<void> = Promise.resolve()
      .then(() => taskRef.current(controller.signal))
      .catch(() => undefined)
      .finally(() => {
        if (inFlightRef.current === run) {
          inFlightRef.current = null;
        }
      });
    inFlightRef.current = run;
    return run;
  }, []);

  const refresh = useCallback((): Promise<void> => {
    const current = inFlightRef.current;
    if (current === null) {
      return runOnce();
    }
    queuedRef.current ??= current.then(() => {
      queuedRef.current = null;
      return runOnce();
    });
    return queuedRef.current;
  }, [runOnce]);

  useEffect(() => {
    if (!enabled) {
      return undefined;
    }
    activeRef.current = true;
    let timer: ReturnType<typeof setInterval> | null = null;

    const start = (): void => {
      if (timer !== null) {
        return;
      }
      void runOnce();
      timer = setInterval(() => {
        void runOnce();
      }, intervalMs);
    };
    const pause = (): void => {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    };
    const onVisibilityChange = (): void => {
      if (document.visibilityState === 'hidden') {
        pause();
      } else {
        start();
      }
    };

    if (document.visibilityState !== 'hidden') {
      start();
    }
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      activeRef.current = false;
      pause();
      document.removeEventListener('visibilitychange', onVisibilityChange);
      controllerRef.current?.abort();
      controllerRef.current = null;
      inFlightRef.current = null;
      queuedRef.current = null;
    };
  }, [enabled, intervalMs, runOnce]);

  return { refresh };
}
