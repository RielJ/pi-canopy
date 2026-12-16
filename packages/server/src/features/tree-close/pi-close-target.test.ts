import { describe, expect, it } from "vitest";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import { piCloseTarget, type PiTreeCloser } from "./feature";

const closer: PiTreeCloser = {
  owns: (rootId) => rootId.startsWith("pt_"),
  close: async () => ({ kind: "not_found", message: "unused" }),
  reopen: async () => ({ kind: "not_found", message: "unused" }),
};

function projection(docs: Record<string, Partial<ThreadDoc>>) {
  return {
    thread: (id: string) => {
      const doc = docs[id];
      return doc === undefined ? undefined : ({ id, doc } as never);
    },
  };
}

describe("piCloseTarget", () => {
  const threads = projection({
    driver: { kind: "fork", featureRootId: "pt_1" },
    oldDriver: { kind: "fork", featureRootId: "42" },
  });

  it("names a pi HEAD itself, and a driver's pi feature tree", () => {
    expect(piCloseTarget(threads, closer, "pt_9")?.rootId).toBe("pt_9");
    expect(piCloseTarget(threads, closer, "driver")?.rootId).toBe("pt_1");
  });

  it("leaves thread trees and unknown ids to the thread close, and everything without pi trees", () => {
    expect(piCloseTarget(threads, closer, "oldDriver")).toBeUndefined();
    expect(piCloseTarget(threads, closer, "nobody")).toBeUndefined();
    expect(piCloseTarget(threads, undefined, "pt_9")).toBeUndefined();
  });
});
