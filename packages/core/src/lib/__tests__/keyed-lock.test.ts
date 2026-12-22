import { describe, expect, it } from "vitest";
import { createKeyedLock } from "@/lib/keyed-lock";

function deferred() {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("createKeyedLock", () => {
  it("runs tasks under one key one at a time, in order", async () => {
    const lock = createKeyedLock();
    const order: string[] = [];
    const gate = deferred();
    const first = lock("a", async () => {
      order.push("first start");
      await gate.promise;
      order.push("first end");
    });
    const second = lock("a", async () => {
      order.push("second");
      return 2;
    });
    await Promise.resolve();
    expect(order).toEqual(["first start"]);
    gate.resolve();
    await first;
    expect(await second).toBe(2);
    expect(order).toEqual(["first start", "first end", "second"]);
  });

  it("does not hold one key's task behind another key", async () => {
    const lock = createKeyedLock();
    const gate = deferred();
    const blocked = lock("a", () => gate.promise);
    expect(await lock("b", async () => "b")).toBe("b");
    gate.resolve();
    await blocked;
  });

  it("frees the key after a task throws", async () => {
    const lock = createKeyedLock();
    await expect(lock("a", async () => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
    expect(await lock("a", async () => "next")).toBe("next");
  });
});
