import { describe, expect, it } from "vitest";
import type { RouteView } from "@/features/journal/messaging/routing";
import { fakeProjection, fakeThread } from "@/features/threads/views/testing";
import {
  attentionOf,
  idleAttentionOf,
  rosterOf,
  routeViewOf,
  runtimeOpenAsk,
  slotHoldingRuns,
} from "./node-messaging";

describe("idleAttentionOf", () => {
  it("waits on you only after the agent's own stop", () => {
    expect(idleAttentionOf({ kind: "needs_you", cause: "ask_user" })).toBe("waits_on_you");
    expect(idleAttentionOf({ kind: "needs_you", cause: "turn_finished" })).toBe("waits_on_you");
    expect(idleAttentionOf({ kind: "needs_you", cause: "approval" })).toBe("other");
    expect(idleAttentionOf({ kind: "needs_you", cause: "merge_conflict" })).toBe("other");
  });

  it("is idle only for a node that ran, and other for one a message must not start", () => {
    expect(idleAttentionOf({ kind: "idle" })).toBe("idle");
    expect(idleAttentionOf({ kind: "ready" })).toBe("other");
    expect(idleAttentionOf({ kind: "behind_dep" })).toBe("other");
    expect(idleAttentionOf(undefined)).toBe("other");
  });
});

describe("attentionOf (multi-tree Grow FR-W4)", () => {
  it("is other for a node in a tree that waits for another, whatever its status", () => {
    const projection = fakeProjection([
      fakeThread("1", { kind: "head", rootId: "1", waitsOn: ["5"] }),
      fakeThread("2", { rootId: "1", parentId: "1" }),
      fakeThread("5", { kind: "head", rootId: "5" }),
    ]);
    expect(attentionOf(projection, "1")).toBe("other");
    expect(attentionOf(projection, "2")).toBe("other");
    expect(attentionOf(projection, "5")).toBe("idle");
  });
});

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
      driverOf: () => undefined,
      treesOf: () => [],
      endedOf: () => undefined,
    };
    expect(rosterOf(view, "12")).toEqual([
      { id: "3", title: "Theme", owns: [] },
      { id: "9", title: "Docs", owns: ["docs/"] },
    ]);
    expect(rosterOf(view, "missing")).toEqual([]);
  });
});

describe("routeViewOf: members", () => {
  it("leaves out deleted and dropped nodes, so the roster and routing never name them", () => {
    const projection = fakeProjection([
      fakeThread("3", { kind: "head", rootId: "3", parentId: null }),
      fakeThread("9", { rootId: "3", parentId: "3", lifecycle: "completed" }),
      fakeThread("12", { rootId: "3", parentId: "3", lifecycle: "dropped" }),
      fakeThread("14", { rootId: "3", parentId: "3", deletedAt: 1 }),
    ]);
    const view = routeViewOf({ projection, plans: () => undefined, journal: () => undefined });
    expect(view.members("3").map(({ id }) => id)).toEqual(["3", "9"]);
    expect(rosterOf(view, "3").map(({ id }) => id)).toEqual(["9"]);
  });
});

describe("routeViewOf and rosterOf across a driver's trees (multi-tree Grow FR-X4, FR-X5)", () => {
  const projection = fakeProjection([
    fakeThread("1", { kind: "head", rootId: "1", parentId: null, title: "Improve" }),
    fakeThread("2", { rootId: "1", parentId: "1", title: "Driver" }),
    fakeThread("3", { kind: "head", rootId: "3", parentId: null, title: "API", featureOf: "2" }),
    fakeThread("4", { rootId: "3", parentId: "3", title: "Routes", planId: "plan-a" }),
    fakeThread("5", {
      kind: "head",
      rootId: "5",
      parentId: null,
      title: "UI",
      featureOf: "2",
      waitsOn: ["3"],
    }),
    fakeThread("6", {
      kind: "head",
      rootId: "6",
      parentId: null,
      title: "Old",
      featureOf: "2",
      mergeState: "merged",
    }),
    fakeThread("7", { rootId: "6", parentId: "6", title: "Old node", planId: "plan-old" }),
  ]);
  const view = routeViewOf({ projection, plans: () => undefined, journal: () => undefined });

  it("names a tree's driver, a driver's trees, and how a tree ended with its plan", () => {
    expect(view.driverOf("3")?.id).toBe("2");
    expect(view.driverOf("1")).toBeUndefined();
    expect(view.treesOf("2").map(({ id }) => id)).toEqual(["3", "5", "6"]);
    expect(view.endedOf("6")).toEqual({ kind: "merged", planId: "plan-old" });
    expect(view.endedOf("3")).toBeUndefined();
  });

  it("gives a HEAD its tree, its driver and the other trees; a driver its trees", () => {
    expect(rosterOf(view, "5")).toEqual([
      { id: "2", title: "Driver", owns: [], scope: "driver" },
      { id: "3", title: "API", owns: [], scope: "tree", waitsOn: [] },
      { id: "6", title: "Old", owns: [], scope: "tree", waitsOn: [] },
    ]);
    expect(rosterOf(view, "2").filter((entry) => entry.scope === "tree")).toEqual([
      { id: "3", title: "API", owns: [], scope: "tree", waitsOn: [] },
      { id: "5", title: "UI", owns: [], scope: "tree", waitsOn: ["API"] },
      { id: "6", title: "Old", owns: [], scope: "tree", waitsOn: [] },
    ]);
    // A node inside a tree sees only its own tree.
    expect(rosterOf(view, "4").map(({ id }) => id)).toEqual(["3"]);
  });

  it("adds the driver's pi trees after its thread trees, with how each ended (slice 39f)", () => {
    const heads = [
      { id: "pt_search", title: "Search" },
      { id: "pt_old", title: "Old search", ended: "closed" as const },
    ];
    const withPi = routeViewOf({
      projection,
      plans: () => undefined,
      journal: () => undefined,
      piHeads: () => ({
        headsOf: (driverId) => (driverId === "2" ? heads : []),
        head: (id) => {
          const found = heads.find((head) => head.id === id);
          return found === undefined ? undefined : { ...found, driverId: "2" };
        },
        deliver: async () => {},
      }),
    });

    expect(withPi.treesOf("2").map(({ id }) => id)).toEqual(["3", "5", "6", "pt_search", "pt_old"]);
    expect(withPi.thread("pt_search")).toEqual({
      id: "pt_search",
      title: "Search",
      rootId: "pt_search",
      parentId: null,
    });
    expect(withPi.endedOf("pt_old")).toEqual({ kind: "closed" });
    expect(withPi.endedOf("pt_search")).toBeUndefined();
    expect(rosterOf(withPi, "2").map(({ id }) => id)).toContain("pt_search");
  });
});

describe("runtimeOpenAsk (tree workflow C5b)", () => {
  const titles = new Map([
    ["3", "Theme"],
    ["9", "Docs"],
  ]);
  const titleOf = (id: string) => titles.get(id);
  const key = { askId: "12:a", from: "12", kind: "code", question: "Which names?" } as const;
  const view = (toId: string, toTitle: string) => ({
    askId: "12:a",
    question: "Which names?",
    kind: "code",
    toId,
    toTitle,
  });

  it("names the node a node-stage ask waits on", () => {
    expect(runtimeOpenAsk({ ...key, to: "9", stage: "node" }, titleOf)).toEqual({
      to: "node",
      nodeId: "9",
      title: "Docs",
      view: view("9", "Docs"),
    });
  });
  it("reads a parent-stage ask as waiting on the parent, naming who it was handed over from", () => {
    expect(runtimeOpenAsk({ ...key, to: "3", stage: "parent" }, titleOf)).toEqual({
      to: "parent",
      handedOverFrom: null,
      view: view("3", "Theme"),
    });
    expect(runtimeOpenAsk({ ...key, to: "3", stage: "parent", via: "9" }, titleOf)).toEqual({
      to: "parent",
      handedOverFrom: "Docs",
      view: view("3", "Theme"),
    });
  });
  it("is null with no open ask, and falls back to the id for an unknown node", () => {
    expect(runtimeOpenAsk(undefined, titleOf)).toBeNull();
    expect(runtimeOpenAsk({ ...key, to: "77", stage: "node" }, titleOf)).toEqual({
      to: "node",
      nodeId: "77",
      title: "77",
      view: view("77", "77"),
    });
  });
});
