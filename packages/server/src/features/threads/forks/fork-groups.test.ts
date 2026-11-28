import type { ForkGroup, ForksDoc } from "@pi-canopy/shared/threads/fork-group";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import { describe, expect, it } from "vitest";
import {
  branchesToCancel,
  descendantProgress,
  groupProgress,
  joinOpenGroup,
  openGroup,
  shouldSettle,
} from "./fork-groups";

function doc(overrides: Partial<ThreadDoc> = {}): ThreadDoc {
  return {
    kind: "fork",
    title: "Branch",
    rootId: "1",
    parentId: "1",
    forkGroupId: null,
    anchorEntryId: null,
    brief: null,
    mode: "discuss",
    lifecycle: "active",
    archived: false,
    dependsOn: [],
    summary: null,
    dropReason: null,
    createdAt: 1,
    ...overrides,
  };
}

function group(overrides: Partial<ForkGroup> = {}): ForkGroup {
  return {
    id: "fg-1-1",
    anchorEntryId: "10",
    branchIds: [],
    state: "open",
    createdAt: 1,
    ...overrides,
  };
}

function rows(map: Record<string, ThreadDoc>) {
  return (id: string) => map[id];
}

describe("descendantProgress (tree workflow U1)", () => {
  const lookup = rows({
    a: doc({ lifecycle: "completed" }),
    b: doc({ lifecycle: "active" }),
    a1: doc({ lifecycle: "active" }),
    a2: doc({ lifecycle: "completed" }),
  });
  const forks: Record<string, ForksDoc> = {
    s: {
      groups: [
        group({ id: "fg-s-1", branchIds: ["a"], state: "settled" }),
        group({ id: "fg-s-2", branchIds: ["b"] }),
      ],
    },
    a: { groups: [group({ id: "fg-a-1", branchIds: ["a1", "a2"] })] },
  };

  it("counts every descendant across settled and open groups, recursively", () => {
    expect(descendantProgress("s", (id) => forks[id], lookup)).toEqual({ settled: 2, total: 4 });
  });

  it("returns 0 of 0 for a thread with no groups", () => {
    expect(descendantProgress("b", (id) => forks[id], lookup)).toEqual({ settled: 0, total: 0 });
  });

  it("counts each thread once when docs list it twice or loop back", () => {
    const looped: Record<string, ForksDoc> = {
      s: { groups: [group({ branchIds: ["a", "a"] })] },
      a: { groups: [group({ branchIds: ["s", "a1"] })] },
    };
    expect(descendantProgress("s", (id) => looped[id], lookup)).toEqual({ settled: 1, total: 2 });
  });
});

describe("joinOpenGroup (FR-7)", () => {
  it("creates a group anchored at the latest entry when none is open", () => {
    const forks: ForksDoc = { groups: [group({ state: "settled", branchIds: ["2"] })] };
    const joined = joinOpenGroup(forks, {
      parentId: "1",
      branchId: "3",
      latestEntryId: "20",
      now: 5,
    });
    expect(joined).toEqual({
      id: "fg-1-2",
      anchorEntryId: "20",
      branchIds: ["3"],
      state: "open",
      createdAt: 5,
    });
    expect(forks.groups).toHaveLength(2);
  });

  it("joins the open group and keeps its anchor, so there is at most one open group", () => {
    const forks: ForksDoc = { groups: [group({ branchIds: ["2"] })] };
    joinOpenGroup(forks, { parentId: "1", branchId: "3", latestEntryId: "30", now: 5 });
    joinOpenGroup(forks, { parentId: "1", branchId: "3", latestEntryId: "30", now: 6 });
    expect(forks.groups).toEqual([group({ branchIds: ["2", "3"] })]);
    expect(forks.groups.filter((g) => g.state === "open")).toHaveLength(1);
    expect(openGroup(forks)?.anchorEntryId).toBe("10");
  });
});

describe("settling and cancel (FR-9, W6.3)", () => {
  const lookup = rows({
    a: doc({ lifecycle: "completed" }),
    b: doc({ lifecycle: "active" }),
    c: doc({ lifecycle: "dropped" }),
    d: doc({ lifecycle: "draft", deletedAt: 9 }),
  });

  it("counts completed, dropped, deleted and missing branches as settled", () => {
    expect(groupProgress(group({ branchIds: ["a", "b", "c", "d", "gone"] }), lookup)).toEqual({
      settled: 4,
      total: 5,
      splitting: false,
    });
  });

  it("settles only an open group with at least one branch, all settled", () => {
    expect(shouldSettle(group({ branchIds: [] }), lookup)).toBe(false);
    expect(shouldSettle(group({ branchIds: ["a", "b"] }), lookup)).toBe(false);
    expect(shouldSettle(group({ branchIds: ["a", "c", "d"] }), lookup)).toBe(true);
    expect(shouldSettle(group({ branchIds: ["a"], state: "settled" }), lookup)).toBe(false);
  });

  it("cancel drops only the branches that have not settled", () => {
    expect(
      branchesToCancel(
        group({ branchIds: ["a", "b", "c", "e"] }),
        rows({
          a: doc({ lifecycle: "completed" }),
          b: doc({ lifecycle: "active" }),
          c: doc({ lifecycle: "dropped" }),
          e: doc({ lifecycle: "draft" }),
        }),
      ),
    ).toEqual(["b", "e"]);
  });
});
