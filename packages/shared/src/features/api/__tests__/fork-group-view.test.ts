import { describe, expect, it } from "vitest";
import {
  ForkGroupViewSchema,
  composerBanner,
  formatComposerBanner,
  type ForkBranchView,
  type ForkGroupView,
} from "../views";

const branch = (id: string, overrides: Partial<ForkBranchView> = {}): ForkBranchView => ({
  id,
  title: `Branch ${id}`,
  kind: "fork",
  status: { kind: "discussing" },
  canComplete: true,
  canReopen: false,
  pulled: false,
  waitsOn: [],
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

  it("parses a Done branch with its summary, Reopen, pulled flag and waits-on titles (W10.5)", () => {
    const done = branch("b1", {
      status: { kind: "done" },
      canComplete: false,
      canReopen: true,
      pulled: true,
      summary: "Use TanStack Router.",
      waitsOn: [{ id: "b0", title: "Pick a bundler" }],
    });
    const group = { ...open, branches: [done, ...open.branches.slice(1)] };
    expect(ForkGroupViewSchema.parse(group)).toEqual(group);
  });

  it("parses a running and a failed split (W10.4)", () => {
    const running = { ...open, split: { state: "running" } };
    const failed = { ...open, split: { state: "failed", error: "model refused", requestId: "r9" } };
    expect(ForkGroupViewSchema.parse(running)).toEqual(running);
    expect(ForkGroupViewSchema.parse(failed)).toEqual(failed);
  });

  it("parses an empty group", () => {
    const empty = { ...open, settled: 0, total: 0, branches: [] };
    expect(ForkGroupViewSchema.parse(empty)).toEqual(empty);
  });

  it.each<[string, unknown]>([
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
    ["a failed split without its requestId", { ...open, split: { state: "failed", error: "x" } }],
    ["a split in an unknown state", { ...open, split: { state: "done" } }],
    ...(["canReopen", "pulled", "waitsOn"] as const).map((field): [string, unknown] => {
      const { [field]: _omitted, ...rest } = branch("b1");
      return [
        `a branch without ${field}`,
        { ...open, branches: [rest, ...open.branches.slice(1)] },
      ];
    }),
    [
      "a waits-on entry without a title",
      {
        ...open,
        branches: [
          branch("b1", { waitsOn: [] }),
          { ...branch("b2"), waitsOn: [{ id: "b1" }] },
          branch("b3"),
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
    ).toBe(
      "Waiting on 2 open branches — you can still reply here anytime, or work through the branches first.",
    );
    expect(
      formatComposerBanner({ kind: "waiting_on_branches", groupId: "g2", openBranches: 1 }),
    ).toBe(
      "Waiting on 1 open branch — you can still reply here anytime, or work through the branches first.",
    );
  });
});
