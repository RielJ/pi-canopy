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
