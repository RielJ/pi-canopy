import { describe, expect, it } from "vitest";
import {
  CleanupFeatureArgsSchema,
  LaunchPlanArgsSchema,
  MergeFeatureArgsSchema,
  ProposeCompleteArgsSchema,
  ProposeThreadsArgsSchema,
  SplitThreadsArgsSchema,
  proposedThreadKey,
} from "../agent-tools";
import { PlanBranchesSchema, planBranchParent, runFirstOutsideSkills } from "../plan";
import { ThreadDocSchema, ThreadSkillsSchema } from "../thread-doc";

const preLfHead = {
  kind: "head",
  title: "Root",
  rootId: "r1",
  parentId: null,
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
};

const branch = (key: string, extra: object = {}) => ({
  key,
  title: `T ${key}`,
  brief: "Do it",
  mode: "build" as const,
  dependsOn: [],
  tags: [],
  ...extra,
});

describe("ThreadDoc loop factory fields (\u00a76.1)", () => {
  it("parses a pre-LF row with every LF field absent", () => {
    const doc = ThreadDocSchema.parse(preLfHead);
    expect(doc.projectId).toBeUndefined();
    expect(doc.skills).toBeUndefined();
    expect(doc.extensions).toBeUndefined();
  });

  it("parses a feature-root HEAD and a driver", () => {
    const head = ThreadDocSchema.parse({
      ...preLfHead,
      projectId: "p1",
      featureOf: "d1",
      featureBranch: "canopy/feat-login",
      mergeState: "conflict",
      mergeConflictFiles: ["src/a.ts"],
      cleanup: "offered",
    });
    expect(head.mergeState).toBe("conflict");
    const driver = ThreadDocSchema.parse({
      ...preLfHead,
      featureRootId: "r2",
      waves: 2,
      autoWake: false,
      skills: { picked: ["tdd"], runFirst: ["tdd"] },
      extensions: ["guard"],
    });
    expect(driver.waves).toBe(2);
  });

  it("rejects an unknown mergeState and negative waves", () => {
    expect(ThreadDocSchema.safeParse({ ...preLfHead, mergeState: "done" }).success).toBe(false);
    expect(ThreadDocSchema.safeParse({ ...preLfHead, waves: -1 }).success).toBe(false);
  });

  it("rejects runFirst outside picked", () => {
    expect(ThreadSkillsSchema.safeParse({ picked: ["a"], runFirst: ["b"] }).success).toBe(false);
    expect(ThreadSkillsSchema.safeParse({ picked: ["a", "b"], runFirst: ["b"] }).success).toBe(
      true,
    );
  });
});

describe("plan nodes (FR-I4)", () => {
  it("parses pre-LF branches and reads an absent parent as head", () => {
    const [first] = PlanBranchesSchema.parse([branch("b1")]);
    expect(first && planBranchParent(first)).toEqual({ kind: "head" });
  });

  it("accepts a tree of parents, skills and extensions", () => {
    expect(
      PlanBranchesSchema.safeParse([
        branch("b1", { parent: { kind: "thread", threadId: "t9" }, skills: ["tdd"] }),
        branch("b2", {
          parent: { kind: "branch", key: "b1" },
          skills: ["tdd", "design"],
          runFirst: ["design"],
          extensions: ["guard"],
        }),
      ]).success,
    ).toBe(true);
  });

  it("rejects runFirst that is not a subset of skills", () => {
    const result = PlanBranchesSchema.safeParse([
      branch("b1", { skills: ["tdd"], runFirst: ["design"] }),
    ]);
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe('runFirst skill "design" is not in skills');
    expect(runFirstOutsideSkills({ runFirst: ["x"] })).toEqual(["x"]);
  });

  it("rejects a branch parent with an unknown or later key", () => {
    const unknown = PlanBranchesSchema.safeParse([
      branch("b1", { parent: { kind: "branch", key: "zz" } }),
    ]);
    expect(unknown.success).toBe(false);
    expect(unknown.error?.issues[0]?.message).toBe(
      'parent "zz" is not a branch earlier in the plan',
    );
    expect(
      PlanBranchesSchema.safeParse([
        branch("b1", { parent: { kind: "branch", key: "b2" } }),
        branch("b2"),
      ]).success,
    ).toBe(false);
    expect(
      PlanBranchesSchema.safeParse([branch("b1", { parent: { kind: "branch", key: "b1" } })])
        .success,
    ).toBe(false);
  });
});

describe("loop factory agent tools", () => {
  it("parses a pre-LF propose_threads call unchanged", () => {
    const args = ProposeThreadsArgsSchema.parse({
      threads: [{ title: "A", brief: "Do A", mode: "build" }],
    });
    expect(args.threads[0]).toEqual({ title: "A", brief: "Do A", mode: "build" });
  });

  it("accepts the extended propose_threads input", () => {
    const args = ProposeThreadsArgsSchema.parse({
      threads: [
        { title: "A", brief: "Do A", mode: "discuss", key: "spec" },
        {
          title: "B",
          brief: "Do B",
          mode: "build",
          parent: { kind: "branch", key: "spec" },
          skills: ["tdd"],
          runFirst: ["tdd"],
          extensions: ["guard"],
        },
      ],
    });
    expect(args.threads.map((t, i) => proposedThreadKey(t, i))).toEqual(["spec", "b2"]);
  });

  it("adds a runFirst skill missing from skills instead of rejecting the call", () => {
    const node = { title: "A", brief: "x", mode: "build" } as const;
    for (const schema of [ProposeThreadsArgsSchema, SplitThreadsArgsSchema]) {
      const args = schema.parse({
        threads: [
          { ...node, skills: ["shadcn"], runFirst: ["local-tdd"] },
          { ...node, title: "B", runFirst: ["tdd"] },
          { ...node, title: "C", skills: ["tdd"], runFirst: ["tdd"] },
        ],
      });
      expect(args.threads.map((t) => t.skills)).toEqual([
        ["shadcn", "local-tdd"],
        ["tdd"],
        ["tdd"],
      ]);
    }
  });

  it("rejects bad parents and duplicate keys in propose_threads", () => {
    const parse = (threads: object[]) => ProposeThreadsArgsSchema.safeParse({ threads }).success;
    expect(
      parse([{ title: "A", brief: "x", mode: "build", parent: { kind: "branch", key: "b9" } }]),
    ).toBe(false);
    expect(
      parse([
        { title: "A", brief: "x", mode: "build" },
        { title: "B", brief: "x", mode: "build", key: "b1" },
      ]),
    ).toBe(false);
  });

  it("parses the driver and feature-HEAD tool arguments", () => {
    expect(LaunchPlanArgsSchema.parse({ planId: "p1" })).toEqual({ planId: "p1" });
    // Thread-structure FR-H1: `brief` is the handoff doc; the old `{ title, text }` is refused.
    const brief = {
      title: " Dark mode ",
      goal: "A dark theme.",
      acceptanceBar: "AA contrast.",
      constraints: "None.",
      decisions: [],
      escalation: "Scope goes to the user.",
    };
    expect(LaunchPlanArgsSchema.parse({ planId: "p1", brief })).toEqual({
      planId: "p1",
      brief: { ...brief, title: "Dark mode" },
    });
    expect(
      LaunchPlanArgsSchema.safeParse({ planId: "p1", brief: { title: "A", text: "x" } }).success,
    ).toBe(false);
    expect(
      LaunchPlanArgsSchema.safeParse({ planId: "p1", brief: { ...brief, title: " " } }).success,
    ).toBe(false);
    expect(ProposeCompleteArgsSchema.safeParse({ summary: " " }).success).toBe(false);
    expect(MergeFeatureArgsSchema.parse({})).toEqual({});
    expect(MergeFeatureArgsSchema.safeParse({ force: true }).success).toBe(false);
    expect(CleanupFeatureArgsSchema.parse({ keep: true })).toEqual({ keep: true });
  });
});
