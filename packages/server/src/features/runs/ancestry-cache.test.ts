import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type AncestryCheck, createAncestryCache } from "./ancestry-cache";

const HEAD = "a".repeat(40);
const START = "b".repeat(40);

function deferred(): {
  promise: Promise<boolean | undefined>;
  resolve: (value: boolean | undefined) => void;
} {
  let resolve: (value: boolean | undefined) => void = () => {};
  const promise = new Promise<boolean | undefined>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe("createAncestryCache", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("notifies every thread that asked while the check was pending", async () => {
    const answer = deferred();
    const check = vi.fn<AncestryCheck>(() => answer.promise);
    const notify = vi.fn<(threadId: string) => void>();
    const cache = createAncestryCache({ check, notify, onError: () => {} });

    expect(cache.contained({ repoPath: "/repo", head: HEAD, start: START, threadId: "t1" })).toBe(
      "pending",
    );
    expect(cache.contained({ repoPath: "/repo", head: HEAD, start: START, threadId: "t2" })).toBe(
      "pending",
    );
    answer.resolve(false);
    await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(2));

    expect(check).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls.map(([id]) => id).sort()).toEqual(["t1", "t2"]);
    expect(cache.contained({ repoPath: "/repo", head: HEAD, start: START, threadId: "t1" })).toBe(
      false,
    );
  });

  it("retries an unknown answer instead of caching it as contained", async () => {
    const answers: (boolean | undefined)[] = [undefined, false];
    const check = vi.fn<AncestryCheck>(async () => answers.shift());
    const notify = vi.fn<(threadId: string) => void>();
    const cache = createAncestryCache({ check, notify, onError: () => {}, retryDelayMs: 1000 });

    expect(cache.contained({ repoPath: "/repo", head: HEAD, start: START, threadId: "t1" })).toBe(
      "pending",
    );
    await vi.advanceTimersByTimeAsync(0);
    // Unknown is not cached: the thread is told to re-derive after the delay.
    expect(notify).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(notify).toHaveBeenCalledWith("t1");

    expect(cache.contained({ repoPath: "/repo", head: HEAD, start: START, threadId: "t1" })).toBe(
      "pending",
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(check).toHaveBeenCalledTimes(2);
    expect(cache.contained({ repoPath: "/repo", head: HEAD, start: START, threadId: "t1" })).toBe(
      false,
    );
  });

  it("settles on contained after the last attempt is still unknown", async () => {
    const check = vi.fn<AncestryCheck>(async () => undefined);
    const notify = vi.fn<(threadId: string) => void>();
    const cache = createAncestryCache({
      check,
      notify,
      onError: () => {},
      retryDelayMs: 10,
      maxAttempts: 2,
    });

    for (let i = 0; i < 4; i++) {
      cache.contained({ repoPath: "/repo", head: HEAD, start: START, threadId: "t1" });
      await vi.advanceTimersByTimeAsync(10);
    }

    expect(check).toHaveBeenCalledTimes(2);
    expect(cache.contained({ repoPath: "/repo", head: HEAD, start: START, threadId: "t1" })).toBe(
      true,
    );
  });

  it("forgets a check that threw, so the next ask runs git again", async () => {
    const check = vi
      .fn<AncestryCheck>()
      .mockRejectedValueOnce(new Error("spawn EAGAIN"))
      .mockResolvedValueOnce(true);
    const onError = vi.fn<(err: unknown) => void>();
    const cache = createAncestryCache({ check, notify: () => {}, onError });

    cache.contained({ repoPath: "/repo", head: HEAD, start: START, threadId: "t1" });
    await vi.advanceTimersByTimeAsync(0);
    expect(onError).toHaveBeenCalledTimes(1);

    cache.contained({ repoPath: "/repo", head: HEAD, start: START, threadId: "t1" });
    await vi.advanceTimersByTimeAsync(0);
    expect(cache.contained({ repoPath: "/repo", head: HEAD, start: START, threadId: "t1" })).toBe(
      true,
    );
  });

  it("drops a thread's waits and pending retries on forget", async () => {
    const answer = deferred();
    const notify = vi.fn<(threadId: string) => void>();
    const cache = createAncestryCache({ check: () => answer.promise, notify, onError: () => {} });

    cache.contained({ repoPath: "/repo", head: HEAD, start: START, threadId: "t1" });
    cache.forget("t1");
    answer.resolve(false);
    await vi.advanceTimersByTimeAsync(0);

    expect(notify).not.toHaveBeenCalled();
  });
});
