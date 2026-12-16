import { describe, expect, it } from "vitest";
import { NewPlanBranchesSchema, PlanBranchesInputSchema, PlanBranchesSchema } from "../plan";
import {
  normalizeOwnedPath,
  OwnedPathSchema,
  ownedPathsOverlap,
  ownsWithGranted,
} from "../owned-path";
import { buildChains, planChains } from "../plan-chains";
import {
  childCountIssues,
  missingAcceptBarIssues,
  planStructureIssues,
  planWarnings,
} from "../plan-structure";
import type { StructureBranch } from "../structure";

function build(key: string, owns: string[], extra: Partial<StructureBranch> = {}): StructureBranch {
  return { key, mode: "build", dependsOn: [], owns, accept: ["pnpm test"], ...extra };
}

function discuss(key: string, extra: Partial<StructureBranch> = {}): StructureBranch {
  return { key, mode: "discuss", dependsOn: [], ...extra };
}

const messages = (branches: StructureBranch[]) =>
  planStructureIssues(branches).map((issue) => issue.message);

describe("owned paths (FR-P4)", () => {
  it("normalizes ./, trailing / and empty segments", () => {
    expect(normalizeOwnedPath("./packages//web/")).toBe("packages/web");
    expect(OwnedPathSchema.parse(" ./a/b/ ")).toBe("a/b");
  });

  it("rejects absolute paths, .. segments and globs", () => {
    expect(OwnedPathSchema.safeParse("/etc").success).toBe(false);
    expect(OwnedPathSchema.safeParse("a/../b").success).toBe(false);
    expect(OwnedPathSchema.safeParse("src/**/*.ts").success).toBe(false);
    expect(OwnedPathSchema.safeParse("./").success).toBe(false);
  });

  it("overlaps on equal paths and segment prefixes only", () => {
    expect(ownedPathsOverlap("a/b", "a/b")).toBe(true);
    expect(ownedPathsOverlap("a/b", "a/b/c")).toBe(true);
    expect(ownedPathsOverlap("a/b/c", "a/b")).toBe(true);
    expect(ownedPathsOverlap("a/b", "a/bc")).toBe(false);
  });

  it("adds granted paths after the planned ones, normalized and without repeats", () => {
    expect(ownsWithGranted({ planned: ["src/a"], granted: ["./src/b/", "src/a"] })).toEqual([
      "src/a",
      "src/b",
    ]);
    expect(ownsWithGranted({ planned: undefined, granted: undefined })).toEqual([]);
  });
});

describe("parent rule (FR-P1, AC-A1)", () => {
  it("accepts a build node under a build node: order by nesting", () => {
    expect(
      messages([
        build("api", ["server/api"]),
        build("ui", ["web/ui"], { parent: { kind: "branch", key: "api" } }),
      ]),
    ).toEqual([]);
  });

  it("accepts a discuss node under a build node, at any depth: it waits for the build", () => {
    // Tree 4428: decisions that need a build's output sit under that build, not under the HEAD
    // with a brief that says "wait until it is Done".
    expect(
      messages([
        build("p1", ["skills"]),
        build("p2", ["research"], { parent: { kind: "branch", key: "p1" } }),
        build("p3", ["mockups"], { parent: { kind: "branch", key: "p2" } }),
        discuss("p4", { parent: { kind: "branch", key: "p3" } }),
      ]),
    ).toEqual([]);
  });

  it("rejects children of a discuss node that waits for a build, naming both", () => {
    const found = messages([
      build("api", ["server/api"]),
      discuss("talk", { parent: { kind: "branch", key: "api" } }),
      build("ui", ["web/ui"], { parent: { kind: "branch", key: "talk" } }),
    ]);
    expect(found).toEqual([
      expect.stringContaining('"ui" sits under discuss node "talk", which waits for a build node'),
    ]);
  });

  it("accepts build nodes under the HEAD and under a discuss sub-head", () => {
    expect(
      messages([
        discuss("area"),
        build("api", ["server/api"], { parent: { kind: "branch", key: "area" } }),
        build("ui", ["web/ui"], { parent: { kind: "head" } }),
      ]),
    ).toEqual([]);
  });

  it("accepts a discuss node under a live build thread", () => {
    const issues = planStructureIssues(
      [discuss("x", { parent: { kind: "thread", threadId: "t1" } })],
      () => ({ head: false, mode: "build", depth: 3, buildChain: 1, title: "Job" }),
    );
    expect(issues).toEqual([]);
  });

  it("treats a live HEAD thread parent as the HEAD", () => {
    const six = Array.from({ length: 6 }, (_, i) =>
      build(`n${i}`, [`p${i}`], { parent: { kind: "thread", threadId: "head" } }),
    );
    const issues = planStructureIssues(six, () => ({
      head: true,
      mode: "discuss",
      depth: 0,
      buildChain: 0,
      title: "Feature",
    }));
    expect(issues.map((i) => i.message)).toEqual([
      expect.stringContaining("6 build nodes sit directly under"),
    ]);
  });
});

describe("depth rule (FR-S2, AC-A10)", () => {
  it("rejects a discuss node under a discuss sub-head", () => {
    const found = messages([
      discuss("s1"),
      discuss("s2", { parent: { kind: "branch", key: "s1" } }),
    ]);
    expect(found).toEqual([
      expect.stringContaining('discuss node "s2" sits under discuss node "s1"'),
    ]);
  });

  it("accepts a build chain of 3 and rejects a 4th", () => {
    const chain = [
      discuss("s"),
      build("b1", ["a"], { parent: { kind: "branch", key: "s" } }),
      build("b2", ["a"], { parent: { kind: "branch", key: "b1" } }),
      build("b3", ["a"], { parent: { kind: "branch", key: "b2" } }),
    ];
    expect(messages(chain)).toEqual([]);
    const four = [...chain, build("b4", ["a"], { parent: { kind: "branch", key: "b3" } })];
    expect(messages(four)).toEqual([
      expect.stringContaining('"b4" is build node 4 in a row under build node "b3"'),
    ]);
  });

  it("continues a live build thread's chain", () => {
    const issues = planStructureIssues(
      [build("n", ["a"], { parent: { kind: "thread", threadId: "t" } })],
      () => ({ head: false, mode: "build", depth: 4, buildChain: 3, title: "Third" }),
    );
    expect(issues.map((i) => i.message)).toEqual([
      expect.stringContaining('build node 4 in a row under build thread "Third"'),
    ]);
  });
});

describe("owns rule (FR-P2, FR-P3, AC-A2, AC-A3)", () => {
  it("requires owns on build nodes and forbids it on discuss nodes", () => {
    expect(
      messages([build("b", []), discuss("d", { owns: ["x"] })]).map((m) => m.slice(0, 20)),
    ).toEqual(['build node "b" must ', 'discuss node "d" own']);
  });

  it("rejects parallel build nodes whose owns overlap, naming both and the paths", () => {
    const found = messages([build("a", ["web/graph"]), build("b", ["web/graph/canvas"])]);
    expect(found).toEqual([
      '"a" and "b" run in parallel but both own "web/graph" ~ "web/graph/canvas"; nest one under the other or split the paths',
    ]);
  });

  it("accepts overlap when a dependsOn path joins them, in either direction", () => {
    const chain = [
      build("a", ["web/graph"]),
      build("mid", ["server"], { dependsOn: [{ kind: "branch", key: "a" }] }),
      build("c", ["web/graph"], { dependsOn: [{ kind: "branch", key: "mid" }] }),
    ];
    expect(messages(chain)).toEqual([]);
  });

  it("accepts overlap between a build node and its build ancestor", () => {
    const nested = [
      build("a", ["web/graph"]),
      build("b", ["server"], { parent: { kind: "branch", key: "a" } }),
      build("c", ["web/graph/canvas"], { parent: { kind: "branch", key: "b" } }),
    ];
    expect(messages(nested)).toEqual([]);
  });

  it("accepts overlap when dependsOn reaches a node nested below the other", () => {
    // 11 waits for 02, which starts after 01 is Done, which starts after 00 is Done.
    const plan = [
      discuss("lead"),
      build("00", ["backend/trip_plan"], { parent: { kind: "branch", key: "lead" } }),
      build("01", ["backend/trip_text"], { parent: { kind: "branch", key: "00" } }),
      build("02", ["backend/llm"], { parent: { kind: "branch", key: "01" } }),
      build("11", ["backend/trip_plan"], {
        parent: { kind: "branch", key: "lead" },
        dependsOn: [{ kind: "branch", key: "02" }],
      }),
    ];
    expect(messages(plan)).toEqual([]);
  });

  it("accepts overlap with what a node's build ancestor waits for", () => {
    const plan = [
      build("x", ["web/form"]),
      build("y", ["server"], { dependsOn: [{ kind: "branch", key: "x" }] }),
      build("z", ["web/form/card"], { parent: { kind: "branch", key: "y" } }),
    ];
    expect(messages(plan)).toEqual([]);
  });

  it("rejects overlap between build siblings under one discuss lead", () => {
    const plan = [
      discuss("lead"),
      build("b", ["web"], { parent: { kind: "branch", key: "lead" } }),
      build("c", ["web"], { parent: { kind: "branch", key: "lead" } }),
    ];
    expect(messages(plan)).toEqual([expect.stringContaining('"b" and "c" run in parallel')]);
  });

  it("rejects overlap between build siblings under one build parent", () => {
    const siblings = [
      build("a", ["server"]),
      build("b", ["web"], { parent: { kind: "branch", key: "a" } }),
      build("c", ["web"], { parent: { kind: "branch", key: "a" } }),
    ];
    expect(messages(siblings)).toEqual([expect.stringContaining('"b" and "c" run in parallel')]);
  });

  it("does not treat a/b and a/bc as overlapping", () => {
    expect(messages([build("a", ["a/b"]), build("b", ["a/bc"])])).toEqual([]);
  });
});

describe("sub-head count rule (FR-S1, AC-A4)", () => {
  const six = Array.from({ length: 6 }, (_, i) => build(`n${i}`, [`p${i}`]));

  it("rejects more than 5 build nodes directly under the HEAD", () => {
    expect(messages(six)).toEqual([expect.stringContaining("6 build nodes sit directly under")]);
  });

  it("accepts them grouped under discuss sub-heads", () => {
    const grouped = [
      discuss("s1"),
      discuss("s2"),
      ...six.map((node, i) => ({
        ...node,
        parent: { kind: "branch" as const, key: i < 3 ? "s1" : "s2" },
      })),
    ];
    expect(messages(grouped)).toEqual([]);
  });
});

describe("acceptance bar (tree workflow K3)", () => {
  const under = (key: string) => ({ parent: { kind: "branch" as const, key } });

  it("refuses a new plan's build node with neither accept nor acceptManual", () => {
    const bare = (extra: Partial<StructureBranch>) =>
      missingAcceptBarIssues([build("a", ["a"], { accept: undefined, ...extra })]).map(
        (issue) => issue.message,
      );
    expect(bare({})).toEqual([expect.stringContaining('"a" needs accept commands')]);
    expect(bare({ acceptManual: [{ bar: "looks right" }] })).toEqual([]);
    expect(bare({ accept: ["pnpm test"] })).toEqual([]);
  });

  it("saves a build node with no bar and warns about it (W12.6)", () => {
    const node = {
      key: "a",
      title: "A",
      brief: "B",
      tags: [],
      mode: "build",
      dependsOn: [],
      owns: ["a"],
    };
    expect(PlanBranchesInputSchema.safeParse([node]).success).toBe(true);
    const parsed = NewPlanBranchesSchema.parse([node]);
    expect(planWarnings(parsed)).toEqual([expect.stringContaining('"A" needs accept commands')]);
    expect(planWarnings(NewPlanBranchesSchema.parse([{ ...node, accept: ["pnpm test"] }]))).toEqual(
      [],
    );
  });

  it("refuses an acceptance bar on a discuss node and review on a build node", () => {
    expect(messages([discuss("d", { accept: ["pnpm test"] })])).toEqual([
      expect.stringContaining("only build nodes are gated"),
    ]);
    expect(messages([build("a", ["a"], { review: true })])).toEqual([
      expect.stringContaining("review is for discuss nodes"),
    ]);
  });

  const childMessages = (branches: StructureBranch[]) =>
    childCountIssues(branches).map((issue) => issue.message);

  it("refuses a node with 5 children and accepts 4", () => {
    const children = (n: number) =>
      Array.from({ length: n }, (_, i) => build(`c${i}`, [`p${i}`], under("s")));
    expect(childMessages([discuss("s"), ...children(4)])).toEqual([]);
    expect(childMessages([discuss("s"), ...children(5)])).toEqual([
      expect.stringContaining("has 5 children"),
    ]);
  });

  it("refuses a discuss sub-head that groups one node", () => {
    expect(childMessages([discuss("s"), build("a", ["a"], under("s"))])).toEqual([
      expect.stringContaining('"s" groups 1 node'),
    ]);
  });

  it("saves a one-node sub-head and warns about it (W12.6)", () => {
    const plan = [
      { key: "s", title: "S", brief: "B", tags: [], mode: "discuss", dependsOn: [] },
      {
        key: "a",
        title: "A",
        brief: "B",
        tags: [],
        mode: "build",
        dependsOn: [],
        owns: ["a"],
        accept: ["pnpm test"],
        parent: { kind: "branch", key: "s" },
      },
    ];
    expect(PlanBranchesInputSchema.safeParse(plan).success).toBe(true);
    const parsed = NewPlanBranchesSchema.parse(plan);
    expect(planWarnings(parsed)).toEqual([expect.stringContaining('"S" groups 1 node')]);
  });

  it("finds strict linear chains for U6", () => {
    const plan = [
      build("a", ["x"]),
      build("b", ["x/b"], under("a")),
      build("c", ["x/b/c"], under("b")),
      build("solo", ["y"]),
      discuss("s"),
      build("s1", ["z1"], under("s")),
      build("s2", ["z2"], under("s")),
      build("s2a", ["z2/a"], under("s2")),
    ];
    expect(planChains(plan)).toEqual([
      ["a", "b", "c"],
      ["s2", "s2a"],
    ]);
  });

  it("breaks a chain at a node that waits on other nodes through dependsOn (U6)", () => {
    const plan = [
      build("a", ["x"]),
      build("other", ["y"]),
      build("b", ["x/b"], { ...under("a"), dependsOn: [{ kind: "branch", key: "other" }] }),
      build("c", ["x/c"], under("b")),
    ];
    // b waits on "other" as well as a, so it cannot run in a's conversation, nor c in b's.
    expect(planChains(plan)).toEqual([]);
  });

  it("keeps a chain whose node lists only its own parent in dependsOn (U6)", () => {
    const plan = [
      build("a", ["x"]),
      build("b", ["x/b"], { ...under("a"), dependsOn: [{ kind: "branch", key: "a" }] }),
    ];
    expect(planChains(plan)).toEqual([["a", "b"]]);
  });

  it("keeps only runs of 2 or more Build nodes as chain agents (U6)", () => {
    const plan = [
      build("a", ["x"]),
      build("b", ["x/b"], under("a")),
      discuss("d", under("b")),
      build("e", ["x/e"], under("d")),
      build("f", ["x/f"], under("e")),
      build("g", ["x/g"], under("f")),
    ];
    expect(planChains(plan)).toEqual([["a", "b", "d", "e", "f", "g"]]);
    expect(buildChains(plan)).toEqual([
      ["a", "b"],
      ["e", "f", "g"],
    ]);
  });
});

describe("plan schemas", () => {
  const base = {
    title: "T",
    brief: "B",
    tags: [],
  };

  it("accepts a plan that breaks only policy rules, and lists each as a warning (W12.6)", () => {
    const old = [{ ...base, key: "b0", mode: "build", dependsOn: [] }];
    expect(PlanBranchesSchema.safeParse(old).success).toBe(true);
    const parsed = NewPlanBranchesSchema.parse(old);
    expect(planWarnings(parsed)).toEqual([
      expect.stringContaining("must list the paths it owns"),
      expect.stringContaining('"T" needs accept commands'),
    ]);
  });

  it("accepts 6 build nodes under the HEAD and warns about the sub-head count (W12.6)", () => {
    const flat = Array.from({ length: 6 }, (_, i) => ({
      ...base,
      key: `b${i}`,
      mode: "build",
      dependsOn: [],
      owns: [`p${i}`],
      accept: ["pnpm test"],
    }));
    const parsed = NewPlanBranchesSchema.parse(flat);
    expect(planWarnings(parsed)).toEqual([expect.stringContaining("6 build nodes sit directly")]);
  });

  it("warns once per broken rule, including a live parent's child count (W12.6)", () => {
    const plan = [build("a", ["a"]), build("b", ["b"])].map((branch) => ({
      ...branch,
      parent: { kind: "thread" as const, threadId: "t1" },
    }));
    expect(planWarnings(plan)).toEqual([]);
    expect(planWarnings(plan, { children: () => 3 })).toEqual([
      expect.stringContaining('"a" gives its parent 5 children'),
    ]);
  });

  it("rejects only structure errors on an edited plan, and warns about the rest", () => {
    const edited = [
      { ...base, key: "b0", mode: "build", dependsOn: [], owns: ["a"], accept: ["pnpm test"] },
      { ...base, key: "b1", mode: "build", dependsOn: [], owns: ["a"], accept: ["pnpm test"] },
      {
        ...base,
        key: "b2",
        mode: "discuss",
        dependsOn: [],
        owns: ["x"],
        parent: { kind: "branch", key: "b0" },
      },
      {
        ...base,
        key: "b3",
        mode: "build",
        dependsOn: [],
        owns: ["y"],
        accept: ["pnpm test"],
        parent: { kind: "branch", key: "b2" },
      },
    ];
    const result = PlanBranchesInputSchema.safeParse(edited);
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path)).toEqual([[3, "parent"]]);
    const warned = PlanBranchesInputSchema.parse(edited.slice(0, 3));
    expect(planWarnings(warned)).toEqual([
      'discuss node "T" owns no paths; only build nodes change code',
      expect.stringMatching(/run in parallel but both own "a"/),
    ]);
  });
});
