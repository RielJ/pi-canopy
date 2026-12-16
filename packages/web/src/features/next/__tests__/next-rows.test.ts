import type { NextRow } from "@pi-canopy/shared/contract/sync/next-rows";
import { describe, expect, it } from "vitest";
import { nextRowHash, nextRowHint, nextRowKey, nextRowLabel, nextSections } from "../next-rows";

const base = { rootId: "r1", lastActivityAt: 1, meta: "" };
const ready: NextRow = { ...base, group: "ready", threadId: "t1", shortId: "aaaa", title: "One" };
const failed: NextRow = {
  ...base,
  group: "failed",
  threadId: "t2",
  shortId: "bbbb",
  title: "Two",
  meta: "Tests failed",
};
const plan: NextRow = {
  ...base,
  group: "plan",
  threadId: "t2",
  shortId: "bbbb",
  title: "Two",
  meta: "Plan: 3 branches",
  planId: "p1",
  toolCallId: "call-1",
  branchCount: 3,
};

describe("nextSections", () => {
  it("groups rows in NEXT_GROUPS order and leaves out empty groups", () => {
    const sections = nextSections([ready, plan, failed]);
    expect(sections.map((s) => s.label)).toEqual(["Failed", "Plan to review", "Ready"]);
    expect(sections[0]?.rows).toEqual([failed]);
  });

  it("is empty for no rows", () => {
    expect(nextSections([])).toEqual([]);
  });
});

describe("next row helpers", () => {
  it("links a plan row to its plan card", () => {
    expect(nextRowHash(plan)).toBe("plan-p1");
    expect(nextRowHash(ready)).toBeUndefined();
  });

  it("keys a thread's plan row apart from its status row", () => {
    expect(nextRowKey(plan)).not.toBe(nextRowKey(failed));
  });

  it("names the row by title, group and meta", () => {
    expect(nextRowLabel(failed)).toBe("Two, Failed, Tests failed");
    expect(nextRowLabel(ready)).toBe("One, Ready");
  });

  it("says what opening the row does", () => {
    expect(nextRowHint(plan)).toBe("Review plan");
    expect(nextRowHint(failed)).toBe("Open chat");
  });
});
