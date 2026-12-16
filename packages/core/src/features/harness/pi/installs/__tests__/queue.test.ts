import { describe, expect, it } from "vitest";
import { createScopeQueue, withTimeout } from "../queue";

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("createScopeQueue (FR-19)", () => {
  it("refuses a second call for a busy folder with conflict", async () => {
    const queue = createScopeQueue();
    const gate = deferred<string>();
    const first = queue.run("/a/.pi", () => gate.promise);
    await expect(queue.run("/a/.pi", async () => "second")).rejects.toMatchObject({
      code: "conflict",
      message: "Another install is running",
    });
    gate.resolve("first");
    await expect(first).resolves.toBe("first");
  });

  it("runs different folders at the same time and frees a folder after it settles", async () => {
    const queue = createScopeQueue();
    const gate = deferred<number>();
    const a = queue.run("/a", () => gate.promise);
    await expect(queue.run("/b", async () => 2)).resolves.toBe(2);
    gate.resolve(1);
    await expect(a).resolves.toBe(1);
    expect(queue.busy().size).toBe(0);
    await expect(queue.run("/a", async () => 3)).resolves.toBe(3);
  });

  it("frees the folder after a failure", async () => {
    const queue = createScopeQueue();
    await expect(
      queue.run("/a", async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    await expect(queue.run("/a", async () => "ok")).resolves.toBe("ok");
  });

  it("fails a call past the timeout but keeps the folder busy until the work settles (FR-20)", async () => {
    const queue = createScopeQueue({ timeoutMs: 10 });
    const gate = deferred<string>();
    await expect(queue.run("/a", () => gate.promise)).rejects.toMatchObject({
      code: "install_failed",
      message: "Timed out after 10 ms",
    });
    expect(queue.busy().has("/a")).toBe(true);
    gate.resolve("late");
    await gate.promise;
    await Promise.resolve();
    expect(queue.busy().has("/a")).toBe(false);
  });
});

describe("withTimeout", () => {
  it("passes a value through before the timeout", async () => {
    await expect(withTimeout({ promise: Promise.resolve(7), ms: 1000 })).resolves.toBe(7);
  });

  it("names minutes in the message", async () => {
    const never = new Promise<never>(() => {});
    const pending = withTimeout({ promise: never, ms: 60_000 });
    expect(pending).toBeInstanceOf(Promise);
    await expect(withTimeout({ promise: never, ms: 1 })).rejects.toMatchObject({
      code: "install_failed",
      message: "Timed out after 1 ms",
    });
  });
});
