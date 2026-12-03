import { describe, expect, it } from "vitest";
import type { OpenAskKey } from "./ask-signal";
import {
  asksBack,
  cycleWith,
  resolveTarget,
  type RouteNode,
  type RouteView,
  userOnlyReason,
} from "./routing";

const nodes: RouteNode[] = [
  { id: "root", title: "Feature", rootId: "root", parentId: null },
  { id: "area-1", title: "UI area", rootId: "root", parentId: "root" },
  { id: "tokens-1", title: "Tokens", rootId: "root", parentId: "area-1" },
  { id: "button-1", title: "Button", rootId: "root", parentId: "area-1" },
  { id: "twin-a", title: "Docs", rootId: "root", parentId: "root" },
  { id: "twin-b", title: "Docs", rootId: "root", parentId: "root" },
];

function view(input: { owns?: Record<string, string[]>; changedBy?: string } = {}): RouteView {
  return {
    thread: (id) => nodes.find((node) => node.id === id),
    members: (rootId) => nodes.filter((node) => node.rootId === rootId),
    shortId: (id) => id.slice(0, 3),
    ownsOf: (id) => input.owns?.[id] ?? [],
    lastChangedBy: async () => input.changedBy,
    driverOf: () => undefined,
    treesOf: () => [],
    endedOf: () => undefined,
  };
}

function ask(from: string, to: string): OpenAskKey {
  return { askId: `${from}:1`, from, to, stage: "node", kind: "code", question: "q" };
}

describe("resolveTarget (C5a)", () => {
  it("resolves parent, you, ids, short ids and titles", async () => {
    const v = view();
    expect(await resolveTarget(v, "tokens-1", "parent")).toEqual({ kind: "node", id: "area-1" });
    expect(await resolveTarget(v, "tokens-1", "you")).toEqual({ kind: "you" });
    expect(await resolveTarget(v, "tokens-1", "thread:but")).toEqual({
      kind: "node",
      id: "button-1",
    });
    expect(await resolveTarget(v, "tokens-1", "button")).toEqual({ kind: "node", id: "button-1" });
  });

  it("sends the HEAD's parent to the user", async () => {
    expect(await resolveTarget(view(), "root", "parent")).toEqual({ kind: "you" });
  });

  it("refuses an ambiguous title and names the ids", async () => {
    expect(await resolveTarget(view(), "tokens-1", "Docs")).toEqual({
      kind: "unknown",
      message: '"Docs" names several nodes (thread:twi, thread:twi). Use an id.',
    });
  });

  it("finds a file's owner, then its last changer", async () => {
    const owned = view({ owns: { "button-1": ["src/button/"] } });
    expect(await resolveTarget(owned, "tokens-1", { ownerOf: "./src/button/a.ts" })).toEqual({
      kind: "node",
      id: "button-1",
    });
    const changed = view({ changedBy: "area-1" });
    expect(await resolveTarget(changed, "tokens-1", { ownerOf: "src/x.ts" })).toEqual({
      kind: "node",
      id: "area-1",
    });
    expect((await resolveTarget(view(), "tokens-1", { ownerOf: "src/x.ts" })).kind).toBe("unknown");
  });
});

describe("userOnlyReason (C5a)", () => {
  it("sends product, secret and permission kinds to the user", () => {
    expect(userOnlyReason("product", "Which layout?")).toContain("product");
    expect(userOnlyReason("permission", "May I?")).toContain("permission");
  });

  it("sends credential and outside-repo questions to the user", () => {
    expect(userOnlyReason("code", "Where is the API key for Stripe?")).toBeDefined();
    expect(userOnlyReason("code", "Can I read ~/.config/app.json?")).toBeDefined();
  });

  it("leaves design tokens and plain code questions to nodes", () => {
    expect(userOnlyReason("code", "Which color tokens does Button use?")).toBeUndefined();
    expect(userOnlyReason("brief", "What does parseTheme return?")).toBeUndefined();
  });
});

describe("cycleWith (C5a)", () => {
  it("finds the ask that waits back on the asker", () => {
    const open = [ask("b", "c"), ask("c", "a")];
    expect(cycleWith(open, "a", "b")?.from).toBe("c");
    expect(cycleWith(open, "x", "b")).toBeUndefined();
  });
});

describe("asksBack (C5a)", () => {
  it("is true only for an answer that ends with a question", () => {
    expect(asksBack("Use rem. Why?")).toBe(true);
    expect(asksBack("Is it rem? Yes, rem.")).toBe(false);
  });
});

describe("resolveTarget between a driver and its trees (multi-tree Grow FR-X)", () => {
  const driver: RouteNode = { id: "drv", title: "Driver", rootId: "improve", parentId: "improve" };
  const heads: RouteNode[] = [
    { id: "root", title: "Feature", rootId: "root", parentId: null },
    { id: "api", title: "API tree", rootId: "api", parentId: null },
    { id: "old", title: "Old tree", rootId: "old", parentId: null },
  ];
  const all = [...nodes, driver, ...heads.slice(1)];
  const ends: Record<string, { kind: "done" | "merged" | "closed"; planId?: string }> = {
    old: { kind: "merged", planId: "plan-7" },
    api: { kind: "done" },
  };
  const v: RouteView = {
    thread: (id) => all.find((node) => node.id === id),
    members: (rootId) => all.filter((node) => node.rootId === rootId),
    shortId: (id) => id.slice(0, 3),
    ownsOf: () => [],
    lastChangedBy: async () => undefined,
    driverOf: (rootId) => (heads.some((head) => head.rootId === rootId) ? driver : undefined),
    treesOf: (id) => (id === "drv" ? heads : []),
    endedOf: (rootId) => ends[rootId],
  };

  it("a HEAD reaches its driver; a node inside the tree does not", async () => {
    expect(await resolveTarget(v, "root", "driver")).toEqual({ kind: "node", id: "drv" });
    expect(await resolveTarget(v, "tokens-1", "driver")).toEqual({
      kind: "unknown",
      message: 'Only a HEAD reaches the driver. Ask "parent" instead.',
    });
  });

  it("a HEAD reaches the HEADs of the driver's other trees by id or title, not their nodes", async () => {
    expect(await resolveTarget(v, "root", "API tree")).toEqual({ kind: "node", id: "api" });
    expect(await resolveTarget(v, "root", "thread:api")).toEqual({ kind: "node", id: "api" });
    expect(await resolveTarget(v, "api", "UI area")).toMatchObject({ kind: "unknown" });
  });

  it("the driver reaches a Done HEAD, and is refused a merged tree with the plan to follow", async () => {
    expect(await resolveTarget(v, "drv", "API tree")).toEqual({ kind: "node", id: "api" });
    expect(await resolveTarget(v, "drv", "Old tree")).toEqual({
      kind: "unknown",
      message: '"Old tree" is merged. Propose a new tree with after: ["plan-7"].',
    });
  });

  it("a tree with no driver has no driver target", async () => {
    const plain: RouteView = { ...v, driverOf: () => undefined };
    expect(await resolveTarget(plain, "root", "driver")).toEqual({
      kind: "unknown",
      message: "This tree has no driver.",
    });
  });
});
