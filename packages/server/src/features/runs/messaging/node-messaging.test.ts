import { describe, expect, it } from "vitest";
import type { RouteView } from "@/features/journal/messaging/routing";
import { rosterOf, slotHoldingRuns } from "./node-messaging";

describe("slotHoldingRuns (tree workflow C5a)", () => {
  it("leaves runs parked on an ask out of the build-slot count", () => {
    const parked = new Set(["12", "14"]);
    expect(slotHoldingRuns(["12", "13", "14", "15"], (id) => parked.has(id))).toEqual(["13", "15"]);
  });
});

describe("rosterOf (tree workflow C5a)", () => {
  it("lists the other live nodes of the tree in id order, with their owns", () => {
    const nodes = [
      { id: "12", title: "Tokens", rootId: "3", parentId: "3" },
      { id: "3", title: "Theme", rootId: "3", parentId: null },
      { id: "9", title: "Docs", rootId: "3", parentId: "3" },
    ];
    const view: RouteView = {
      thread: (id) => nodes.find((node) => node.id === id),
      members: () => nodes,
      shortId: (id) => id,
      ownsOf: (id) => (id === "9" ? ["docs/"] : []),
      lastChangedBy: async () => undefined,
    };
    expect(rosterOf(view, "12")).toEqual([
      { id: "3", title: "Theme", owns: [] },
      { id: "9", title: "Docs", owns: ["docs/"] },
    ]);
    expect(rosterOf(view, "missing")).toEqual([]);
  });
});
