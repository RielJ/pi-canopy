import type { ConversationId } from "@earendil-works/pi-durable";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import type { CanopyNoticeData } from "@pi-canopy/shared/threads/transcript-entries";
import { budgetLine, launchBudget } from "@pi-canopy/shared/tree-metrics/tree-budget";
import { describe, expect, it } from "vitest";
import { fakeProjection, fakeThread } from "@/features/threads/views/testing";
import { budgetPausedOf } from "@/features/threads/views/views";
import { watchBudgets } from "./budget-watch";
import { ledgerCost, treeSpend } from "./tree-spend";

const ROOT_DOC: Partial<ThreadDoc> = {
  kind: "head",
  rootId: "1",
  parentId: null,
  featureOf: "driver",
  featureBranch: "canopy/feat-x",
  budget: { usd: 10, spentUsd: 0 },
};

function setUp() {
  const root = fakeThread("1", ROOT_DOC);
  const node = fakeThread("2", { rootId: "1", parentId: "1", mode: "build" });
  const other = fakeThread("3", { rootId: "3", parentId: null, kind: "head" });
  const projection = fakeProjection([root, node, other]);
  /** Spend per conversation id, set by each test. */
  const costs = new Map<ConversationId, number>();
  const notices: { threadId: string; data: CanopyNoticeData }[] = [];
  let commits = 0;
  let clock = 1_000;
  const watch = watchBudgets({
    projection,
    spend: async (id) => costs.get(id) ?? 0,
    updateThread: async (threadId, patch) => {
      const thread = projection.thread(threadId);
      if (thread === undefined) return;
      commits += 1;
      patch(thread.doc);
    },
    notice: async (threadId, data) => {
      notices.push({ threadId, data });
    },
    log: { warn: () => undefined },
    now: () => clock,
    debounceMs: 60_000,
  });
  return {
    root,
    node,
    other,
    projection,
    watch,
    notices,
    commits: () => commits,
    spend(rootCost: number, nodeCost: number) {
      costs.set(root.conversationId, rootCost);
      costs.set(node.conversationId, nodeCost);
    },
    tick(ms: number) {
      clock += ms;
    },
  };
}

describe("watchBudgets (tree workflow K10)", () => {
  it("crossing the budget pauses the tree, pings once, and reports the overshoot", async () => {
    const t = setUp();
    t.spend(2, 3);
    await t.watch.check("1");
    expect(t.root.doc.budget).toEqual({ usd: 10, spentUsd: 5 });
    expect(budgetPausedOf(t.projection, t.node)).toBeUndefined();

    t.spend(4, 6.5);
    t.tick(10);
    await t.watch.check("1");
    expect(t.root.doc.budget).toEqual({ usd: 10, spentUsd: 10.5, overAt: 1_010 });
    expect(t.notices).toEqual([
      {
        threadId: "1",
        data: expect.objectContaining({ cause: "budget_reached", budgetUsd: 10, spentUsd: 10.5 }),
      },
    ]);
    // Every thread in the tree reads as paused; another tree does not.
    expect(budgetPausedOf(t.projection, t.node)?.id).toBe("1");
    expect(budgetPausedOf(t.projection, t.other)).toBeUndefined();

    // A running turn finishes past the budget: spend still updates, no second ping.
    t.spend(4, 9);
    t.tick(10);
    await t.watch.check("1");
    expect(t.root.doc.budget).toEqual({ usd: 10, spentUsd: 13, overAt: 1_010 });
    expect(t.notices).toHaveLength(1);
    expect(budgetLine(t.root.doc.budget ?? { usd: 0, spentUsd: 0 })).toBe(
      "$13.00 of $10.00, $3.00 over",
    );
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

  it("raising the budget above the spend lifts the pause; crossing again pings again", async () => {
    const t = setUp();
    t.spend(6, 6);
    await t.watch.check("1");
    expect(t.root.doc.budget?.overAt).toBeDefined();

    const raised = await t.watch.setBudget("1", 20);
    expect(raised).toEqual({ usd: 20, spentUsd: 12 });
    expect(t.root.doc.budget).toEqual({ usd: 20, spentUsd: 12 });
    expect(budgetPausedOf(t.projection, t.node)).toBeUndefined();

    t.spend(10, 10);
    await t.watch.check("1");
    expect(t.notices).toHaveLength(2);
    t.watch.stop();
  });

  it("a budget set at or below the spend pauses without a ping", async () => {
    const t = setUp();
    t.spend(3, 3);
    await t.watch.check("1");
    expect(await t.watch.setBudget("1", 5)).toEqual({ usd: 5, spentUsd: 6, overAt: 1_000 });
    await t.watch.check("1");
    expect(t.notices).toEqual([]);
    t.watch.stop();
  });

  it("refuses a thread that is not a feature root", async () => {
    const t = setUp();
    expect(await t.watch.setBudget("2", 50)).toBeUndefined();
    expect(await t.watch.setBudget("3", 50)).toBeUndefined();
    expect(await t.watch.setBudget("404", 50)).toBeUndefined();
  });

  it("ignores a tree with no budget", async () => {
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
  it("gives headroom over the estimate, with a floor", () => {
    expect(launchBudget(0)).toEqual({ usd: 10, estimateUsd: 1.97, spentUsd: 0 });
    expect(launchBudget(9)).toEqual({ usd: 40, estimateUsd: 19.67, spentUsd: 0 });
  });
});
