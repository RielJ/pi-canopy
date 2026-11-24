import { describe, expect, it } from "vitest";
import { runningThreadRefs } from "./running-threads";

describe("runningThreadRefs", () => {
  it("lists live threads with an active run in id order, skipping unknown and deleted ones", () => {
    const docs = new Map([
      ["10", { rootId: "1", title: "Ten" }],
      ["2", { rootId: "1", title: "Two" }],
      ["3", { rootId: "3", title: "Gone", deletedAt: 5 }],
    ]);
    const refs = runningThreadRefs({
      activeRuns: ["10", "3", "99", "2"],
      thread: (id) => {
        const doc = docs.get(id);
        return doc === undefined ? undefined : { doc };
      },
    });
    expect(refs).toEqual([
      { id: "2", rootId: "1", title: "Two", reason: "running" },
      { id: "10", rootId: "1", title: "Ten", reason: "running" },
    ]);
  });
});
