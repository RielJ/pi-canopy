import type { ProposedThread, SplitThread } from "@pi-canopy/shared/threads/agent-tools";
import { describe, expect, it } from "vitest";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import {
  livePlanWarnings,
  planProposal,
  proposalBranches,
  threadParentProblem,
  unsetTierNote,
  withParentTitles,
} from "./propose-threads";

function proposed(title: string, dependsOnTitles?: string[]): SplitThread {
  return {
    title,
    brief: `brief ${title}`,
    mode: "discuss",
    ...(dependsOnTitles === undefined ? {} : { dependsOnTitles }),
  };
}

describe("withParentTitles (F48)", () => {
  it("stores a known thread parent's title and none for an unknown one", () => {
    const built = proposalBranches({
      threads: [
        { ...proposed("A"), parent: { kind: "thread", threadId: "t1" } },
        { ...proposed("B"), parent: { kind: "thread", threadId: "t1" } },
        { ...proposed("C"), parent: { kind: "thread", threadId: "gone" } },
        { ...proposed("D"), parent: { kind: "head" } },
        proposed("E"),
        { ...proposed("F"), parent: { kind: "thread", threadId: "untitled" } },
      ],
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
  it("keys branches in call order with no sibling dependencies (thread-structure FR-P1)", () => {
    const result = proposalBranches({ threads: [proposed("A"), proposed("B")] });
    expect(result).toMatchObject({
      ok: true,
      branches: [
        { key: "b1", title: "A", dependsOn: [], tags: [] },
        { key: "b2", title: "B", dependsOn: [] },
      ],
    });
  });

  it("maps a build node's dependsOn keys to branch dependencies, so a fan-in may share paths", () => {
    const node = (title: string, key: string, owns: string[]) => ({
      ...proposed(title),
      mode: "build" as const,
      key,
      owns,
      accept: ["pnpm test"],
    });
    const result = proposalBranches({
      threads: [
        node("Playback", "t12", ["web/playback"]),
        node("Routes", "t18", ["web/routes"]),
        // 14 changes files 12 and 18 own; it runs after them, so the overlap is allowed (FR-P3).
        { ...node("Polish", "t14", ["web/playback", "web/routes"]), dependsOn: ["t12", "t18"] },
      ],
    });
    expect(result).toMatchObject({
      ok: true,
      branches: [
        { key: "t12", dependsOn: [] },
        { key: "t18", dependsOn: [] },
        {
          key: "t14",
          dependsOn: [
            { kind: "branch", key: "t12" },
            { kind: "branch", key: "t18" },
          ],
        },
      ],
    });
  });

  it("refuses a dependsOn cycle", () => {
    const node = (title: string, key: string, dependsOn: string[]) => ({
      ...proposed(title),
      mode: "build" as const,
      key,
      owns: [`x/${key}`],
      accept: ["pnpm test"],
      dependsOn,
    });
    const result = proposalBranches({ threads: [node("A", "a", ["b"]), node("B", "b", ["a"])] });
    expect(result).toMatchObject({ ok: false, message: expect.stringContaining("cycle") });
  });

  it("keeps a build node with no acceptance bar and warns about it (K3, W12.6)", () => {
    const result = proposalBranches({
      threads: [{ ...proposed("API"), mode: "build", owns: ["server/api"] }],
    });
    if (!result.ok) throw new Error(result.message);
    expect(
      livePlanWarnings({ branches: result.branches, projection: { thread: () => undefined } }),
    ).toEqual([expect.stringContaining('"API" needs accept commands')]);
  });

  it("keeps a tree node's key, parent, skills, runFirst, extensions, owns and bar (FR-I4, K3)", () => {
    const result = proposalBranches({
      threads: [
        {
          ...proposed("API"),
          mode: "build",
          owns: ["server/api"],
          accept: ["pnpm test -- server/api"],
          key: "api",
          skills: ["tdd"],
          runFirst: ["tdd"],
        },
        {
          ...proposed("UI"),
          mode: "build",
          owns: ["web/ui"],
          acceptManual: [{ bar: "the card matches the mock", needsYou: true }],
          key: "ui",
          parent: { kind: "branch", key: "api" },
          extensions: ["global:lint"],
        },
      ],
    });
    expect(result).toMatchObject({
      ok: true,
      branches: [
        {
          key: "api",
          skills: ["tdd"],
          runFirst: ["tdd"],
          owns: ["server/api"],
          accept: ["pnpm test -- server/api"],
        },
        {
          key: "ui",
          parent: { kind: "branch", key: "api" },
          dependsOn: [],
          extensions: ["global:lint"],
          acceptManual: [{ bar: "the card matches the mock", needsYou: true }],
        },
      ],
    });
  });

  it("names the node with an unknown parent key or a stray runFirst skill", () => {
    const parent = proposalBranches({
      threads: [{ ...proposed("UI"), parent: { kind: "branch", key: "nope" } }],
    });
    expect(parent).toEqual({
      ok: false,
      message: '"UI": parent "nope" is not a branch earlier in the plan',
    });
    const runFirst = proposalBranches({
      threads: [{ ...proposed("API"), runFirst: ["tdd"] }],
    });
    expect(runFirst).toEqual({
      ok: false,
      message: '"API": runFirst skill "tdd" is not in skills',
    });
  });
});

describe("threadParentProblem (thread-structure FR-P1, FR-S2)", () => {
  // HEAD → area (discuss) → job (build) → job2 (build) → job3 (build).
  const docs: Record<string, Pick<ThreadDoc, "kind" | "mode" | "parentId" | "title">> = {
    head: { kind: "head", mode: "discuss", parentId: null, title: "Feature" },
    area: { kind: "side_quest", mode: "discuss", parentId: "head", title: "Area" },
    job: { kind: "side_quest", mode: "build", parentId: "area", title: "Job" },
    job2: { kind: "side_quest", mode: "build", parentId: "job", title: "Job 2" },
    job3: { kind: "side_quest", mode: "build", parentId: "job2", title: "Job 3" },
  };
  const projection = {
    thread: (id: string) => {
      const doc = docs[id];
      return doc === undefined ? undefined : { doc };
    },
  };
  const node = (title: string, threadId: string, mode: "build" | "discuss" = "build") => {
    const thread: ProposedThread = {
      ...proposed(title),
      mode,
      parent: { kind: "thread", threadId },
    };
    return mode === "build"
      ? { ...thread, owns: [title.toLowerCase()], accept: ["pnpm test"] }
      : thread;
  };
  const problem = (threads: ProposedThread[]) => {
    const built = proposalBranches({ threads });
    if (!built.ok) throw new Error(built.message);
    return threadParentProblem({ branches: built.branches, projection });
  };
  /** W12.6: what the card lists; `problem` is null for these. */
  const warned = (threads: ProposedThread[]) => {
    const built = proposalBranches({ threads });
    if (!built.ok) throw new Error(built.message);
    expect(threadParentProblem({ branches: built.branches, projection })).toBeNull();
    return livePlanWarnings({ branches: built.branches, projection });
  };

  it("accepts the HEAD, a discuss sub-head and a build thread as build parents", () => {
    expect(problem([node("A", "head"), node("B", "area"), node("C", "job")])).toBeNull();
  });

  it("accepts a discuss node under a build thread: it waits for the build", () => {
    expect(problem([node("A", "job3", "discuss")])).toBeNull();
  });

  it("warns about a discuss node under a discuss sub-head", () => {
    expect(warned([node("A", "area", "discuss")])).toContainEqual(
      expect.stringContaining('discuss node "A" sits under discuss thread "Area"'),
    );
  });

  it("warns about a 4th build node in a row", () => {
    expect(warned([node("A", "job3")])).toContainEqual(
      expect.stringContaining('"A" is build node 4 in a row'),
    );
  });

  it("U7: warns when a thread parent's live children pass the 4-child cap", () => {
    // `area` has 2 live children and 1 archived one.
    const kids = [
      { parentId: "area", deletedAt: undefined, archived: false },
      { parentId: "area", deletedAt: undefined, archived: false },
      { parentId: "area", deletedAt: undefined, archived: true },
    ];
    const withKids = { ...projection, threads: () => kids.map((doc) => ({ doc })) };
    const check = (threads: ProposedThread[]) => {
      const built = proposalBranches({ threads });
      if (!built.ok) throw new Error(built.message);
      expect(threadParentProblem({ branches: built.branches, projection: withKids })).toBeNull();
      return livePlanWarnings({ branches: built.branches, projection: withKids });
    };
    expect(check([node("A", "area"), node("B", "area")])).toEqual([]);
    expect(check([node("A", "area"), node("B", "area"), node("C", "area")])).toEqual([
      '"A" gives its parent 5 children; a node has at most 4, so put the work under a sub-head or another node',
    ]);
  });
});

describe("unsetTierNote (K9)", () => {
  const ref = { provider: "anthropic", id: "claude-haiku" };
  const node = (model?: "small" | "mid" | "large"): ProposedThread => ({
    title: "t",
    brief: "b",
    mode: "build",
    ...(model === undefined ? {} : { model }),
  });

  it("names each size a node asks for that config.json does not map", () => {
    expect(unsetTierNote([node("small"), node("small"), node("large"), node()], undefined)).toBe(
      'No model is set for size "small", "large" (config.json roleModels), so those nodes run ' +
        "on the default model.",
    );
    expect(unsetTierNote([node("small"), node("large")], { small: ref })).toBe(
      'No model is set for size "large" (config.json roleModels), so those nodes run on the ' +
        "default model.",
    );
  });

  it("says nothing when every asked size is mapped or no size is asked", () => {
    expect(unsetTierNote([node("small")], { small: ref })).toBeUndefined();
    expect(unsetTierNote([node()], undefined)).toBeUndefined();
  });
});
