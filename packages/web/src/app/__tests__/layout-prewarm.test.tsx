import { afterEach, describe, expect, it, vi } from "vitest";
import { whenIdle } from "../layout-prewarm";

describe("whenIdle", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("uses requestIdleCallback when the browser has it", () => {
    const requestIdleCallback = vi.fn<typeof window.requestIdleCallback>(() => 7);
    const cancelIdleCallback = vi.fn<typeof window.cancelIdleCallback>();
    vi.stubGlobal("requestIdleCallback", requestIdleCallback);
    vi.stubGlobal("cancelIdleCallback", cancelIdleCallback);
    const task = vi.fn<() => void>();

    const cancel = whenIdle(task);
    expect(requestIdleCallback).toHaveBeenCalledWith(task, { timeout: 5_000 });
    cancel();
    expect(cancelIdleCallback).toHaveBeenCalledWith(7);
  });

  it("falls back to a timeout, which cancel clears", () => {
    // Fake timers first: they install their own `requestIdleCallback`, which the stub then hides.
    vi.useFakeTimers();
    vi.stubGlobal("requestIdleCallback", undefined);
    const task = vi.fn<() => void>();

    whenIdle(task);
    vi.advanceTimersByTime(1_500);
    expect(task).toHaveBeenCalledTimes(1);

    const cancelled = vi.fn<() => void>();
    whenIdle(cancelled)();
    vi.advanceTimersByTime(1_500);
    expect(cancelled).not.toHaveBeenCalled();
  });
});
