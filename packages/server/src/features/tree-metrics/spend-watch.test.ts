import type { ConversationId } from "@earendil-works/pi-durable";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import { launchBudget } from "@pi-canopy/shared/tree-metrics/tree-budget";
import { describe, expect, it } from "vitest";
import { fakeProjection, fakeThread } from "@/features/threads/views/testing";
import { watchSpend } from "./spend-watch";
import { ledgerCost, treeSpend } from "./tree-spend";

const ROOT_DOC: Partial<ThreadDoc> = {
  kind: "head",
  rootId: "1",
  parentId: null,
  featureOf: "driver",
  featureBranch: "canopy/feat-x",
  budget: { estimateUsd: 10, spentUsd: 0 },
};

function setUp() {
  const root = fakeThread("1", ROOT_DOC);
  const node = fakeThread("2", { rootId: "1", parentId: "1", mode: "build" });
  const other = fakeThread("3", { rootId: "3", parentId: null, kind: "head" });
  const projection = fakeProjection([root, node, other]);
  /** Spend per conversation id, set by each test. */
  const costs = new Map<ConversationId, number>();
  let commits = 0;
  const watch = watchSpend({
    projection,
    spend: async (id) => costs.get(id) ?? 0,
    updateThread: async (threadId, patch) => {
      const thread = projection.thread(threadId);
      if (thread === undefined) return;
      commits += 1;
      patch(thread.doc);
    },
    log: { warn: () => undefined },
    debounceMs: 60_000,
  });
  return {
    root,
    watch,
    commits: () => commits,
    spend(rootCost: number, nodeCost: number) {
      costs.set(root.conversationId, rootCost);
      costs.set(node.conversationId, nodeCost);
    },
  };
}

describe("watchSpend (tree workflow K10)", () => {
  it("tracks spend past the estimate without pausing or flagging the tree", async () => {
    const t = setUp();
    t.spend(2, 3);
    await t.watch.check("1");
    expect(t.root.doc.budget).toEqual({ estimateUsd: 10, spentUsd: 5 });

    t.spend(4, 9);
    await t.watch.check("1");
    expect(t.root.doc.budget).toEqual({ estimateUsd: 10, spentUsd: 13 });
    t.watch.stop();
  });

  it("does not commit for a change smaller than one spend step", async () => {
    const t = setUp();
    t.spend(1, 1);
    await t.watch.check("1");
    const after = t.commits();
    t.spend(1.1, 1);
    await t.watch.check("1");
    expect(t.commits()).toBe(after);
    expect(t.root.doc.budget?.spentUsd).toBe(2);
  });

  it("ignores a tree with no spend record", async () => {
    const t = setUp();
    const commits = t.commits();
    await t.watch.check("3");
    expect(t.commits()).toBe(commits);
  });
});

describe("tree spend", () => {
  it("sums model and tool costs in a ledger", () => {
    const cost = (total: number) => ({ cost: { total } });
    expect(
      ledgerCost({
        models: { a: cost(1.5), b: cost(2) },
        tools: { bash: cost(0.25) },
      } as never),
    ).toBe(3.75);
    expect(ledgerCost(undefined)).toBe(0);
  });

  it("sums the members' conversations", async () => {
    const members = [fakeThread("1"), fakeThread("2")];
    expect(await treeSpend(members, async (id) => id * 2)).toBe(6);
  });
});

describe("launchBudget", () => {
  it("estimates the plan's nodes plus the root", () => {
    expect(launchBudget(0)).toEqual({ estimateUsd: 1.97, spentUsd: 0 });
    expect(launchBudget(9)).toEqual({ estimateUsd: 19.67, spentUsd: 0 });
  });
});
