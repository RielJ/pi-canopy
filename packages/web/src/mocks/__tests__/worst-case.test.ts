import { ThreadHeaderSchema } from "@pi-canopy/shared/contract/threads/thread-header";
import { TreeSummarySchema } from "@pi-canopy/shared/contract/tree/tree";
import { describe, expect, it } from "vitest";
import { threadHeader } from "../thread-fixtures";
import { treeSummaryOf } from "../tree-summary";
import { WORST_CASE_ROOT_ID, worstCase } from "../worst-case";

describe("worstCase", () => {
  const data = worstCase(0);

  it("hangs 40 branches off one head, each with a transcript", () => {
    expect(data.group.parentId).toBe(WORST_CASE_ROOT_ID);
    expect(data.group.branchIds).toHaveLength(40);
    expect(new Set(data.group.branchIds).size).toBe(40);
    for (const id of data.group.branchIds) expect(data.threadViews[id]).toBeDefined();
  });

  it("matches the contract schemas", () => {
    expect(() => TreeSummarySchema.parse(treeSummaryOf(data.root))).not.toThrow();
    for (const thread of data.threads) {
      expect(() => ThreadHeaderSchema.parse(threadHeader(thread.id, thread))).not.toThrow();
    }
  });

  it("points dependsOn at branches in the group, and summaries at Done ones", () => {
    const ids = new Set(data.group.branchIds);
    for (const thread of data.threads) {
      for (const id of thread.dependsOn) expect(ids.has(id)).toBe(true);
    }
    const done = new Set(data.threads.filter((t) => t.status.kind === "done").map((t) => t.id));
    expect(Object.keys(data.summaries).length).toBeGreaterThan(0);
    for (const id of Object.keys(data.summaries)) expect(done.has(id)).toBe(true);
  });
});
