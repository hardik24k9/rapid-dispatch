import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_POLL_INTERVAL_MS, usePolling } from '../src/hooks/use-polling';

let visibility: DocumentVisibilityState = 'visible';

function setVisibility(state: DocumentVisibilityState): void {
  visibility = state;
  document.dispatchEvent(new Event('visibilitychange'));
}

/** A task whose runs the test can hold open and release. */
function controllableTask() {
  const releases: (() => void)[] = [];
  const signals: AbortSignal[] = [];
  const task = vi.fn((signal: AbortSignal) => {
    signals.push(signal);
    return new Promise<void>((resolve) => {
      releases.push(resolve);
    });
  });
  return {
    task,
    signals,
    releaseAll: () => {
      for (const release of releases.splice(0)) release();
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  visibility = 'visible';
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('usePolling', () => {
  it('polls every five seconds by default', async () => {
    expect(DEFAULT_POLL_INTERVAL_MS).toBe(5_000);
    const task = vi.fn(() => Promise.resolve());
    renderHook(() => usePolling(task));

    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(task).toHaveBeenCalledTimes(1); // immediately on mount

    await act(() => vi.advanceTimersByTimeAsync(4_999));
    expect(task).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(task).toHaveBeenCalledTimes(2);
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(task).toHaveBeenCalledTimes(4);
  });

  it('pauses while the tab is hidden', async () => {
    const task = vi.fn(() => Promise.resolve());
    renderHook(() => usePolling(task));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(task).toHaveBeenCalledTimes(1);

    act(() => {
      setVisibility('hidden');
    });
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(task).toHaveBeenCalledTimes(1);
  });

  it('does not start polling while the tab is hidden at mount', async () => {
    visibility = 'hidden';
    const task = vi.fn(() => Promise.resolve());
    renderHook(() => usePolling(task));
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(task).not.toHaveBeenCalled();
  });

  it('runs at once when the tab becomes visible again, then resumes the interval', async () => {
    const task = vi.fn(() => Promise.resolve());
    renderHook(() => usePolling(task));
    await act(() => vi.advanceTimersByTimeAsync(0));
    act(() => {
      setVisibility('hidden');
    });
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(task).toHaveBeenCalledTimes(1);

    act(() => {
      setVisibility('visible');
    });
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(task).toHaveBeenCalledTimes(2);
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(task).toHaveBeenCalledTimes(3);
  });

  it('clears its timer and listener and aborts the run in progress on unmount', async () => {
    const addListener = vi.spyOn(document, 'addEventListener');
    const removeListener = vi.spyOn(document, 'removeEventListener');
    const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval');
    const { task, signals } = controllableTask();

    const { unmount } = renderHook(() => usePolling(task));
    await act(() => vi.advanceTimersByTimeAsync(0));
    const handler = addListener.mock.calls.find(([type]) => type === 'visibilitychange')?.[1];
    expect(handler).toBeDefined();
    expect(vi.getTimerCount()).toBe(1);

    unmount();

    expect(removeListener).toHaveBeenCalledWith('visibilitychange', handler);
    expect(clearIntervalSpy).toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    expect(signals[0]?.aborted).toBe(true);

    await vi.advanceTimersByTimeAsync(30_000);
    setVisibility('visible');
    await vi.advanceTimersByTimeAsync(0);
    expect(task).toHaveBeenCalledTimes(1);
  });

  it('never overlaps runs: ticks while a run is in progress are skipped', async () => {
    const { task, releaseAll } = controllableTask();
    renderHook(() => usePolling(task));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(task).toHaveBeenCalledTimes(1);

    // The first request is slow: three intervals pass without it finishing.
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(task).toHaveBeenCalledTimes(1);

    releaseAll();
    await act(() => vi.advanceTimersByTimeAsync(0));
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(task).toHaveBeenCalledTimes(2);
  });

  it('queues one manual refresh behind a run in progress instead of overlapping', async () => {
    const { task, releaseAll } = controllableTask();
    const { result } = renderHook(() => usePolling(task));
    await act(() => vi.advanceTimersByTimeAsync(0));

    let first!: Promise<void>;
    let second!: Promise<void>;
    act(() => {
      first = result.current.refresh();
      second = result.current.refresh();
    });
    expect(first).toBe(second);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(task).toHaveBeenCalledTimes(1);

    releaseAll();
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(task).toHaveBeenCalledTimes(2); // the queued refresh, after the first finished

    releaseAll();
    await act(async () => {
      await first;
    });
  });

  it('keeps polling after a run fails', async () => {
    const task = vi
      .fn<(signal: AbortSignal) => Promise<void>>()
      .mockRejectedValueOnce(new Error('API down'))
      .mockImplementation(() => {
        throw new Error('synchronous failure');
      });
    renderHook(() => usePolling(task));
    await act(() => vi.advanceTimersByTimeAsync(0));
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(task).toHaveBeenCalledTimes(3);
  });

  it('does nothing while disabled', async () => {
    const task = vi.fn(() => Promise.resolve());
    const { result } = renderHook(() => usePolling(task, { enabled: false }));
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    await act(() => result.current.refresh());
    expect(task).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('uses the latest task without restarting the timer', async () => {
    const first = vi.fn(() => Promise.resolve());
    const second = vi.fn(() => Promise.resolve());
    const { rerender } = renderHook(({ task }) => usePolling(task), {
      initialProps: { task: first },
    });
    await act(() => vi.advanceTimersByTimeAsync(0));
    rerender({ task: second });
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });
});
