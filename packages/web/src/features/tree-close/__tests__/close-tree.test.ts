import { TREE_CLOSE_IDS, treeCloseData } from "@/mocks/tree-close-fixtures";
import { MOCK_IMPROVE_ROOT_ID } from "@/mocks/improve-mock";
import { treeSummaryOf } from "@/mocks/tree-summary";
import type { ClosedTreeView } from "@pi-canopy/shared/contract/threads/thread-summary";
import { describe, expect, it } from "vitest";
import { closedTreeKind, closeTreeSummary, closeTreeTarget, reopenTreeTarget } from "../close-tree";

const IDS = TREE_CLOSE_IDS;
const { roots: rootFixtures, threads } = treeCloseData(0);
const roots = rootFixtures.map(treeSummaryOf);
const byId = (id: string) => {
  const found = threads.find((t) => t.id === id);
  if (found === undefined) throw new Error(`no fixture ${id}`);
  return found;
};
const CLOSED: ClosedTreeView = { rootId: IDS.feature, outcome: "done", reason: null, at: 0 };

describe("closeTreeTarget", () => {
  it("closes a feature from its root HEAD and from its driver, a chat tree from a plain root", () => {
    expect(closeTreeTarget(byId(IDS.feature), roots)).toEqual({
      threadId: IDS.feature,
      title: "Paste screenshots",
      kind: "feature",
    });
    expect(closeTreeTarget(byId(IDS.driver), roots)).toEqual({
      threadId: IDS.driver,
      title: "Paste screenshots",
      kind: "feature",
    });
    expect(closeTreeTarget(byId(IDS.plain), roots)?.kind).toBe("chat");
  });

  it("offers nothing on a node, an unlaunched driver, the Improve root, a closed tree, or while roots load", () => {
    expect(closeTreeTarget(byId(IDS.featureAsk), roots)).toBeNull();
    expect(closeTreeTarget(byId(IDS.otherDriver), roots)).toBeNull();
    expect(closeTreeTarget(byId(MOCK_IMPROVE_ROOT_ID), roots)).toBeNull();
    expect(closeTreeTarget({ ...byId(IDS.feature), closed: CLOSED }, roots)).toBeNull();
    expect(closeTreeTarget(byId(IDS.feature), undefined)).toBeNull();
  });
});

describe("reopenTreeTarget", () => {
  it("reopens from the closed root HEAD and the closed feature's driver only", () => {
    expect(reopenTreeTarget({ ...byId(IDS.feature), closed: CLOSED }, roots)?.kind).toBe("feature");
    expect(reopenTreeTarget({ ...byId(IDS.driver), closed: CLOSED }, roots)).toEqual({
      threadId: IDS.driver,
      title: "Paste screenshots",
      kind: "feature",
    });
    expect(reopenTreeTarget({ ...byId(IDS.featureAsk), closed: CLOSED }, roots)).toBeNull();
    expect(reopenTreeTarget(byId(IDS.feature), roots)).toBeNull();
  });
});

describe("a driver with several trees (multi-tree Grow §3.6)", () => {
  const progress = { done: 0, total: 0, needsYou: 0 };
  const driver = byId(IDS.driver);
  const several = {
    ...driver,
    driver: {
      waves: 2,
      autoWake: true,
      featureRootId: IDS.feature,
      trees: [
        {
          rootId: IDS.feature,
          title: "Paste screenshots",
          status: "running",
          progress,
          waitsOn: [],
        },
        { rootId: "root-second", title: "Second", status: "waiting", progress, waitsOn: [] },
      ],
    },
  } satisfies typeof driver;

  it("offers neither Close nor Reopen from the driver: each tree closes from its HEAD", () => {
    expect(closeTreeTarget(several, roots)).toBeNull();
    expect(reopenTreeTarget({ ...several, closed: CLOSED }, roots)).toBeNull();
  });

  it("reads any of its trees as a feature", () => {
    const second: ClosedTreeView = { ...CLOSED, rootId: "root-second" };
    expect(closedTreeKind(second, several, roots)).toBe("feature");
  });
});

describe("closeTreeSummary", () => {
  it("counts the WIP commits and the worktrees left behind", () => {
    expect(closeTreeSummary({ wipCommits: [], worktreeFailures: [] })).toBe(
      "No uncommitted work to save.",
    );
    const wip = { threadId: "t", branch: "b", sha: "s" };
    expect(
      closeTreeSummary({
        wipCommits: [wip, wip],
        worktreeFailures: [{ threadId: "t", message: "dirty" }],
      }),
    ).toBe("2 WIP commits saved uncommitted work. 1 worktree could not be removed.");
  });
});
