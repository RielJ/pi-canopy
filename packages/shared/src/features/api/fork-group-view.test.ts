import { describe, expect, it } from "vitest";
import {
  ForkGroupViewSchema,
  composerBanner,
  formatComposerBanner,
  type ForkBranchView,
  type ForkGroupView,
} from "./index";

const branch = (id: string, overrides: Partial<ForkBranchView> = {}): ForkBranchView => ({
  id,
  title: `Branch ${id}`,
  kind: "fork",
  status: { kind: "discussing" },
  canComplete: true,
  ...overrides,
});

const open: ForkGroupView = {
  id: "g2",
  anchorEntryId: "e9",
  state: "open",
  settled: 1,
  total: 3,
  branches: [
    branch("b1", { status: { kind: "done" }, canComplete: false }),
    branch("b2", { kind: "side_quest" }),
    branch("b3", { status: { kind: "ready" } }),
  ],
};

const settled: ForkGroupView = {
  id: "g1",
  anchorEntryId: "e1",
  state: "settled",
  settled: 1,
  total: 1,
  branches: [branch("a1", { status: { kind: "dropped" }, canComplete: false })],
};

describe("ForkGroupViewSchema", () => {
  it("parses an open group and a settled one", () => {
    expect(ForkGroupViewSchema.parse(open)).toEqual(open);
    expect(ForkGroupViewSchema.parse(settled)).toEqual(settled);
  });

  it("parses an empty group", () => {
    const empty = { ...open, settled: 0, total: 0, branches: [] };
    expect(ForkGroupViewSchema.parse(empty)).toEqual(empty);
  });

  it.each([
    ["total that differs from the branch count", { ...open, total: 4 }],
    ["settled above total", { ...open, settled: 4, total: 3 }],
    ["an unknown state", { ...open, state: "closed" }],
    [
      "a head branch",
      { ...open, branches: [{ ...branch("b1"), kind: "head" }, ...open.branches.slice(1)] },
    ],
    [
      "a branch without canComplete",
      {
        ...open,
        branches: [
          { id: "b1", title: "x", kind: "fork", status: { kind: "idle" } },
          ...open.branches.slice(1),
        ],
      },
    ],
    [
      "a branch with an unknown status",
      {
        ...open,
        branches: [{ ...branch("b1"), status: { kind: "bogus" } }, ...open.branches.slice(1)],
      },
    ],
  ])("rejects %s", (_name, input) => {
    expect(ForkGroupViewSchema.safeParse(input).success).toBe(false);
  });
});

describe("composerBanner (FR-10)", () => {
  it("is null with no groups or no open group", () => {
    expect(composerBanner([])).toBeNull();
    expect(composerBanner([settled, { ...open, state: "cancelled" }])).toBeNull();
  });

  it("counts the open group's unsettled branches", () => {
    expect(composerBanner([settled, open])).toEqual({
      kind: "waiting_on_branches",
      groupId: "g2",
      openBranches: 2,
    });
  });

  it("formats the banner text", () => {
    expect(
      formatComposerBanner({ kind: "waiting_on_branches", groupId: "g2", openBranches: 2 }),
    ).toBe("Waiting on 2 open branches — you can still reply here anytime");
    expect(
      formatComposerBanner({ kind: "waiting_on_branches", groupId: "g2", openBranches: 1 }),
    ).toBe("Waiting on 1 open branch — you can still reply here anytime");
  });
});
