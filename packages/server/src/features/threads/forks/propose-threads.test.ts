import type { ProposedThread } from "@pi-canopy/shared/threads/agent-tools";
import { describe, expect, it } from "vitest";
import { planProposal, proposalBranches, withParentTitles } from "./propose-threads";

function proposed(title: string, dependsOnTitles?: string[]): ProposedThread {
  return {
    title,
    brief: `brief ${title}`,
    mode: "discuss",
    ...(dependsOnTitles === undefined ? {} : { dependsOnTitles }),
  };
}

describe("withParentTitles (F48)", () => {
  it("stores a known thread parent's title, replaces a sent one and drops an unknown one", () => {
    const built = proposalBranches({
      threads: [
        { ...proposed("A"), parent: { kind: "thread", threadId: "t1" } },
        { ...proposed("B"), parent: { kind: "thread", threadId: "t1", title: "Spoofed" } },
        { ...proposed("C"), parent: { kind: "thread", threadId: "gone", title: "Spoofed" } },
        { ...proposed("D"), parent: { kind: "head" } },
        proposed("E"),
        { ...proposed("F"), parent: { kind: "thread", threadId: "untitled" } },
      ],
      siblings: [],
    });
    if (!built.ok) throw new Error(built.message);
    const titles = new Map([
      ["t1", "Existing"],
      ["untitled", ""],
    ]);
    const parents = withParentTitles({
      branches: built.branches,
      titleOf: (id) => titles.get(id),
    }).map((branch) => branch.parent);
    expect(parents).toEqual([
      { kind: "thread", threadId: "t1", title: "Existing" },
      { kind: "thread", threadId: "t1", title: "Existing" },
      { kind: "thread", threadId: "gone" },
      { kind: "head" },
      undefined,
      { kind: "thread", threadId: "untitled" },
    ]);
  });
});

describe("planProposal (FR-15)", () => {
  it("orders dependencies first and resolves titles to existing ids or call indexes", () => {
    const plan = planProposal({
      threads: [proposed("C", ["A", "Old"]), proposed("A"), proposed("B", ["C"])],
      siblings: [{ id: "7", title: "Old", dependsOn: [] }],
      created: new Map(),
    });
    expect(plan).toEqual({
      ok: true,
      order: [
        { index: 1, dependsOn: [] },
        {
          index: 0,
          dependsOn: [
            { kind: "new", index: 1 },
            { kind: "id", id: "7" },
          ],
        },
        { index: 2, dependsOn: [{ kind: "new", index: 0 }] },
      ],
    });
  });

  it("rejects unknown and ambiguous titles, cycles, and self-dependencies", () => {
    const none = new Map<number, string>();
    expect(planProposal({ threads: [proposed("A", ["Z"])], siblings: [], created: none })).toEqual({
      ok: false,
      message: '"A": no sibling has the title "Z"',
    });
    const twice = [
      { id: "1", title: "X", dependsOn: [] },
      { id: "2", title: "X", dependsOn: [] },
    ];
    expect(
      planProposal({ threads: [proposed("A", ["X"])], siblings: twice, created: none }),
    ).toEqual({ ok: false, message: '"A": several siblings have the title "X"' });
    const cycle = planProposal({
      threads: [proposed("A", ["B"]), proposed("B", ["A"])],
      siblings: [],
      created: none,
    });
    expect(cycle).toMatchObject({ ok: false, message: expect.stringContaining("cycle") });
    const self = planProposal({ threads: [proposed("A", ["A"])], siblings: [], created: none });
    expect(self).toMatchObject({ ok: false, message: expect.stringContaining("cycle") });
    // A cycle through an existing sibling that already depends on a new title's branch is caught
    // by the shared validation too.
    const through = planProposal({
      threads: [proposed("A", ["Old"])],
      siblings: [{ id: "7", title: "Old", dependsOn: ["7"] }],
      created: none,
    });
    expect(through).toMatchObject({ ok: false });
  });

  it("on a rerun, uses the threads an earlier run created instead of treating their titles as duplicates", () => {
    const plan = planProposal({
      threads: [proposed("A"), proposed("B", ["A"])],
      // The earlier run created "A" as thread 11; it is in the open group now.
      siblings: [{ id: "11", title: "A", dependsOn: [] }],
      created: new Map([[0, "11"]]),
    });
    expect(plan).toEqual({
      ok: true,
      order: [
        { index: 0, dependsOn: [] },
        { index: 1, dependsOn: [{ kind: "id", id: "11" }] },
      ],
    });
  });
});

describe("proposalBranches (FR-15, W12)", () => {
  it("keys branches in call order and splits dependencies into branch and thread kinds", () => {
    const result = proposalBranches({
      threads: [proposed("A", ["Sib"]), proposed("B", ["A", "Sib"])],
      siblings: [{ id: "7", title: "Sib", dependsOn: [] }],
    });
    expect(result).toMatchObject({
      ok: true,
      branches: [
        { key: "b1", title: "A", dependsOn: [{ kind: "thread", threadId: "7" }], tags: [] },
        {
          key: "b2",
          dependsOn: [
            { kind: "branch", key: "b1" },
            { kind: "thread", threadId: "7" },
          ],
        },
      ],
    });
  });

  it("rejects unknown titles and cycles inside the call", () => {
    expect(proposalBranches({ threads: [proposed("A", ["Nope"])], siblings: [] })).toEqual({
      ok: false,
      message: '"A": no sibling has the title "Nope"',
    });
    const cycle = proposalBranches({
      threads: [proposed("A", ["B"]), proposed("B", ["C"]), proposed("C", ["A"])],
      siblings: [],
    });
    expect(cycle.ok).toBe(false);
  });

  it("keeps a tree node's key, parent, skills, runFirst and extensions (FR-I4)", () => {
    const result = proposalBranches({
      threads: [
        { ...proposed("API"), key: "api", skills: ["tdd"], runFirst: ["tdd"] },
        {
          ...proposed("UI", ["API"]),
          key: "ui",
          parent: { kind: "branch", key: "api" },
          extensions: ["global:lint"],
        },
      ],
      siblings: [],
    });
    expect(result).toMatchObject({
      ok: true,
      branches: [
        { key: "api", skills: ["tdd"], runFirst: ["tdd"] },
        {
          key: "ui",
          parent: { kind: "branch", key: "api" },
          dependsOn: [{ kind: "branch", key: "api" }],
          extensions: ["global:lint"],
        },
      ],
    });
  });

  it("names the node with an unknown parent key or a stray runFirst skill", () => {
    const parent = proposalBranches({
      threads: [{ ...proposed("UI"), parent: { kind: "branch", key: "nope" } }],
      siblings: [],
    });
    expect(parent).toEqual({
      ok: false,
      message: '"UI": parent "nope" is not a branch earlier in the plan',
    });
    const runFirst = proposalBranches({
      threads: [{ ...proposed("API"), runFirst: ["tdd"] }],
      siblings: [],
    });
    expect(runFirst).toEqual({
      ok: false,
      message: '"API": runFirst skill "tdd" is not in skills',
    });
  });
});
