import { describe, expect, it } from "vitest";
import { createRunSnapshots } from "./run-snapshots";

/** A take that counts its calls and returns `value-<n>`. */
function counter() {
  let calls = 0;
  return {
    take: async () => `value-${++calls}`,
    calls: () => calls,
  };
}

describe("run snapshots", () => {
  it("takes once per run and reuses the snapshot within it", async () => {
    const snapshots = createRunSnapshots<string>();
    const { take, calls } = counter();
    expect(await snapshots.get("t1", take)).toBe("value-1");
    expect(await snapshots.get("t1", take)).toBe("value-1");
    expect(calls()).toBe(1);
  });

  it("keeps one snapshot per thread", async () => {
    const snapshots = createRunSnapshots<string>();
    const { take } = counter();
    expect(await snapshots.get("t1", take)).toBe("value-1");
    expect(await snapshots.get("t2", take)).toBe("value-2");
    snapshots.runEnded("t2");
    expect(await snapshots.get("t1", take)).toBe("value-1");
  });

  it("takes a new snapshot after the run ends", async () => {
    const snapshots = createRunSnapshots<string>();
    const { take } = counter();
    await snapshots.get("t1", take);
    snapshots.runEnded("t1");
    expect(await snapshots.get("t1", take)).toBe("value-2");
  });

  it("drops a rejected take, so the next use retries", async () => {
    const snapshots = createRunSnapshots<string>();
    await expect(snapshots.get("t1", () => Promise.reject(new Error("disk")))).rejects.toThrow(
      "disk",
    );
    expect(await snapshots.get("t1", async () => "ok")).toBe("ok");
  });

  it("a late rejection of an ended run's take keeps the next run's snapshot", async () => {
    const snapshots = createRunSnapshots<string>();
    let reject: (error: Error) => void = () => undefined;
    const old = snapshots.get("t1", () => new Promise<string>((_, no) => (reject = no)));
    snapshots.runEnded("t1");
    const { take, calls } = counter();
    expect(await snapshots.get("t1", take)).toBe("value-1");
    reject(new Error("late"));
    await expect(old).rejects.toThrow("late");
    expect(await snapshots.get("t1", take)).toBe("value-1");
    expect(calls()).toBe(1);
  });
});
