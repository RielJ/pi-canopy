import { describe, expect, it } from "vitest";
import { NewPlanBranchesSchema, PlanBranchesInputSchema, PlanBranchesSchema } from "./plan";
import {
  normalizeOwnedPath,
  OwnedPathSchema,
  ownedPathsOverlap,
  planStructureIssues,
  type StructureBranch,
} from "./plan-structure";

function build(key: string, owns: string[], extra: Partial<StructureBranch> = {}): StructureBranch {
  return { key, mode: "build", dependsOn: [], owns, ...extra };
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

  it("rejects a discuss node under a build node, naming both", () => {
    const found = messages([
      build("api", ["server/api"]),
      discuss("talk", { parent: { kind: "branch", key: "api" } }),
    ]);
    expect(found).toEqual([
      expect.stringContaining('discuss node "talk" sits under build node "api"'),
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

  it("rejects a discuss node under a live build thread", () => {
    const issues = planStructureIssues(
      [discuss("x", { parent: { kind: "thread", threadId: "t1" } })],
      () => ({ head: false, mode: "build", depth: 1, buildChain: 1, title: "Job" }),
    );
    expect(issues.map((i) => i.message)).toEqual([
      expect.stringContaining('under build thread "Job"'),
    ]);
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

describe("plan schemas", () => {
  const base = {
    title: "T",
    brief: "B",
    tags: [],
  };

  it("loads a stored plan from before the rules, and rejects it as a new plan", () => {
    const old = [{ ...base, key: "b0", mode: "build", dependsOn: [] }];
    expect(PlanBranchesSchema.safeParse(old).success).toBe(true);
    expect(NewPlanBranchesSchema.safeParse(old).success).toBe(false);
  });

  it("reports every broken rule at once on an edited plan", () => {
    const edited = [
      { ...base, key: "b0", mode: "build", dependsOn: [], owns: ["a"] },
      { ...base, key: "b1", mode: "build", dependsOn: [], owns: ["a"] },
      {
        ...base,
        key: "b2",
        mode: "discuss",
        dependsOn: [],
        owns: ["x"],
        parent: { kind: "branch", key: "b0" },
      },
    ];
    const result = PlanBranchesInputSchema.safeParse(edited);
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path)).toEqual([
      [2, "owns"],
      [2, "parent"],
      [1, "owns"],
    ]);
  });
});
