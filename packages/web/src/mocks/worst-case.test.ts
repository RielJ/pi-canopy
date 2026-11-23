import { ChatListItemSchema, RootSummarySchema } from "@pi-canopy/shared";
import { describe, expect, it } from "vitest";
import { WORST_CASE_ROOT_ID, worstCase } from "./worst-case";

describe("worstCase", () => {
  const data = worstCase(0);

  it("hangs 40 branches off one head, each with a transcript", () => {
    expect(data.group.parentId).toBe(WORST_CASE_ROOT_ID);
    expect(data.group.branchIds).toHaveLength(40);
    expect(new Set(data.group.branchIds).size).toBe(40);
    for (const id of data.group.branchIds) expect(data.threadViews[id]).toBeDefined();
  });

  it("matches the contract schemas", () => {
    expect(() => RootSummarySchema.parse(data.root)).not.toThrow();
    for (const thread of data.threads) expect(() => ChatListItemSchema.parse(thread)).not.toThrow();
  });

  it("points waits-on at branches in the group", () => {
    const ids = new Set(data.group.branchIds);
    for (const details of Object.values(data.branchDetails)) {
      for (const id of details.waitsOn ?? []) expect(ids.has(id)).toBe(true);
    }
  });
});
