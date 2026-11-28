import type { JournalEntry } from "@pi-canopy/shared/journal/journal";
import type { TreeHealth } from "@pi-canopy/shared/threads/thread-doc";
import { describe, expect, it } from "vitest";
import type { MergeCheck } from "@/features/build/history";
import type { BaseMerge } from "./base-drift";
import {
  CROSS_TREE_INTERVAL_MS,
  createTreeUpkeep,
  type LiveTree,
  withBaseConflict,
  withCrossTree,
} from "./tree-upkeep";

const REPO = "/code";
const tree = (rootId: string): LiveTree => ({
  rootId,
  target: { repoPath: REPO, branch: `canopy/feat-${rootId}` },
  base: "main",
});

function setUp(input: {
  trees: LiveTree[];
  base?: BaseMerge;
  cross?: (theirs: string) => MergeCheck;
}) {
  let clock = 1_000;
  const health = new Map<string, TreeHealth | undefined>();
  const journal: JournalEntry[] = [];
  const reruns: string[] = [];
  const checks: string[] = [];
  const logs: string[] = [];
  const upkeep = createTreeUpkeep({
    trees: () => input.trees,
    mergeBase: async () => input.base ?? { kind: "up_to_date" },
    conflicts: async ({ theirs }) => {
      checks.push(theirs);
      return input.cross?.(theirs) ?? { kind: "clean" };
    },
    recordHealth: async (rootId, update) => {
      health.set(rootId, update(health.get(rootId)));
    },
    journal: () => ({
      append: async (entry) => {
        journal.push(entry);
      },
    }),
    queueReruns: (rootId) => reruns.push(rootId),
    log: (message) => logs.push(message),
    now: () => clock,
  });
  return {
    upkeep,
    health,
    journal,
    reruns,
    checks,
    logs,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe("tree upkeep after a landing (U4b)", () => {
  it("queues the Done nodes' reruns after a clean base merge", async () => {
    const t = setUp({ trees: [tree("a")], base: { kind: "merged", sha: "abc" } });
    await t.upkeep.afterLanding("a");
    expect(t.reruns).toEqual(["a"]);
    expect(t.health.get("a")).toBeUndefined();
  });

  it("records a base conflict for tree done and queues no reruns", async () => {
    const t = setUp({ trees: [tree("a")], base: { kind: "conflict", files: ["src/x.ts"] } });
    await t.upkeep.afterLanding("a");
    expect(t.reruns).toEqual([]);
    expect(t.health.get("a")).toEqual({
      baseConflict: { base: "main", files: ["src/x.ts"], at: 1_000 },
    });
  });

  it("skips the base merge when the tree has no known base", async () => {
    const t = setUp({
      trees: [{ ...tree("a"), base: undefined }],
      base: { kind: "merged", sha: "abc" },
    });
    await t.upkeep.afterLanding("a");
    expect(t.reruns).toEqual([]);
  });

  it("warns both trees about a cross-tree conflict and blocks nothing", async () => {
    const t = setUp({
      trees: [tree("a"), tree("b"), tree("c")],
      cross: (theirs) =>
        theirs === "canopy/feat-b"
          ? { kind: "conflicts", paths: ["src/shared.ts"] }
          : { kind: "clean" },
    });
    await t.upkeep.afterLanding("a");
    expect(t.checks).toEqual(["canopy/feat-b", "canopy/feat-c"]);
    expect(t.health.get("a")?.crossTree).toEqual([
      { otherRootId: "b", files: ["src/shared.ts"], at: 1_000 },
    ]);
    expect(t.health.get("b")?.crossTree).toEqual([
      { otherRootId: "a", files: ["src/shared.ts"], at: 1_000 },
    ]);
    expect(t.health.get("c")).toBeUndefined();
    expect(t.journal.map((entry) => [entry.rootId, entry.type])).toEqual([
      ["a", "cross-tree"],
      ["b", "cross-tree"],
    ]);
  });

  it("runs no cross-tree check for a second landing within 10 minutes", async () => {
    const t = setUp({ trees: [tree("a"), tree("b")] });
    await t.upkeep.afterLanding("a");
    t.advance(CROSS_TREE_INTERVAL_MS - 1);
    await t.upkeep.afterLanding("a");
    expect(t.checks).toEqual(["canopy/feat-b"]);
    t.advance(1);
    await t.upkeep.afterLanding("a");
    expect(t.checks).toEqual(["canopy/feat-b", "canopy/feat-b"]);
  });

  it("checks again at tree done, ignoring the throttle", async () => {
    const t = setUp({ trees: [tree("a"), tree("b")] });
    await t.upkeep.afterLanding("a");
    await t.upkeep.atTreeDone("a");
    expect(t.checks).toEqual(["canopy/feat-b", "canopy/feat-b"]);
  });

  it("logs a failing step instead of throwing", async () => {
    const t = setUp({ trees: [tree("a")] });
    const upkeep = createTreeUpkeep({
      trees: () => [tree("a")],
      mergeBase: async () => {
        throw new Error("boom");
      },
      conflicts: async () => ({ kind: "clean" }),
      recordHealth: async () => {},
      journal: () => undefined,
      queueReruns: () => {},
      log: (message) => t.logs.push(message),
    });
    await expect(upkeep.afterLanding("a")).resolves.toBeUndefined();
    expect(t.logs).toEqual(["tree a: base merge failed: boom"]);
  });
});

describe("tree health reducers", () => {
  it("clears what a clean check no longer finds", () => {
    const conflict = { base: "main", files: ["x"], at: 1 };
    const warning = { otherRootId: "b", files: ["y"], at: 1 };
    const both = withCrossTree(withBaseConflict(undefined, conflict), "b", warning);
    expect(both).toEqual({ baseConflict: conflict, crossTree: [warning] });
    expect(withCrossTree(both, "b", undefined)).toEqual({ baseConflict: conflict });
    expect(withBaseConflict(withCrossTree(both, "b", undefined), undefined)).toBeUndefined();
  });
});
