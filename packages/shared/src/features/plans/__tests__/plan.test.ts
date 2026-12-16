import { describe, expect, it } from "vitest";
import {
  RECOMMENDED_PLAN_BRANCHES,
  overRecommendedPlanSize,
  type Plan,
  type PlanBranch,
  PlanBranchesInputSchema,
  PlanBranchesSchema,
  planBranchKey,
  PlanSchema,
} from "../plan";

function branch(key: string, dependsOn: PlanBranch["dependsOn"] = []): PlanBranch {
  return { key, title: `Branch ${key}`, brief: "Do it.", mode: "discuss", dependsOn, tags: [] };
}

const pending = {
  id: "p1",
  threadId: "t1",
  toolCallId: "call-1",
  taskId: "task-1",
  state: "pending",
  branches: [
    branch("b1"),
    {
      ...branch("b2", [
        { kind: "branch", key: "b1" },
        { kind: "thread", threadId: "t9" },
      ]),
      mode: "build",
      tags: ["api"],
    },
  ],
  createdAt: 1,
  updatedAt: 2,
} satisfies Plan;

describe("planBranchKey", () => {
  it("numbers branches from b1", () => {
    expect([0, 1, 9].map(planBranchKey)).toEqual(["b1", "b2", "b10"]);
  });
});

describe("PlanSchema", () => {
  it("parses a pending plan", () => {
    expect(PlanSchema.parse(pending)).toEqual(pending);
  });

  it("parses a plan that waits for other plans' trees (multi-tree Grow FR-W1)", () => {
    const waiting = { ...pending, after: ["p0"] } satisfies Plan;
    expect(PlanSchema.parse(waiting)).toEqual(waiting);
  });

  it("parses a discarded plan", () => {
    const discarded = { ...pending, state: "discarded" } satisfies Plan;
    expect(PlanSchema.parse(discarded)).toEqual(discarded);
  });

  it("parses a launched plan with a thread per branch", () => {
    const launched = {
      ...pending,
      state: "launched",
      launched: { requestId: "r1", threadIds: { b1: "t10", b2: "t11" } },
    } satisfies Plan;
    expect(PlanSchema.parse(launched)).toEqual(launched);
  });

  it.each([
    ["an unknown state", { ...pending, state: "draft" }],
    ["launched without launch data", { ...pending, state: "launched" }],
    [
      "launched missing a branch's thread",
      { ...pending, state: "launched", launched: { requestId: "r1", threadIds: { b1: "t10" } } },
    ],
    ["no toolCallId", { ...pending, toolCallId: "" }],
    ["no branches", { ...pending, branches: [] }],
    ["an empty after", { ...pending, after: [] }],
    ["after past the limit", { ...pending, after: Array.from({ length: 9 }, (_, i) => `p${i}`) }],
  ])("rejects %s", (_name, input) => {
    expect(PlanSchema.safeParse(input).success).toBe(false);
  });
});

describe("PlanBranchesSchema", () => {
  it("accepts more branches than recommended: the size is advice, not a limit", () => {
    const count = RECOMMENDED_PLAN_BRANCHES + 4;
    const branches = Array.from({ length: count }, (_, i) => branch(planBranchKey(i)));
    expect(PlanBranchesSchema.safeParse(branches).success).toBe(true);
    expect([RECOMMENDED_PLAN_BRANCHES, count].map(overRecommendedPlanSize)).toEqual([false, true]);
  });

  it.each([
    ["duplicate keys", [branch("b1"), branch("b1")]],
    ["a bad key", [branch("B 1")]],
    ["a self dependency", [branch("b1", [{ kind: "branch", key: "b1" }])]],
    ["an unknown branch key", [branch("b1", [{ kind: "branch", key: "b2" }])]],
    [
      "a duplicate dependency",
      [
        branch("b1"),
        branch("b2", [
          { kind: "branch", key: "b1" },
          { kind: "branch", key: "b1" },
        ]),
      ],
    ],
    [
      "a cycle",
      [
        branch("b1", [{ kind: "branch", key: "b3" }]),
        branch("b2", [{ kind: "branch", key: "b1" }]),
        branch("b3", [{ kind: "branch", key: "b2" }]),
      ],
    ],
    ["an empty thread id", [branch("b1", [{ kind: "thread", threadId: "" }])]],
    ["an invalid stored tag", [{ ...branch("b1"), tags: ["Not Normal"] }]],
    ["an empty title", [{ ...branch("b1"), title: " " }]],
  ])("rejects %s", (_name, input) => {
    expect(PlanBranchesSchema.safeParse(input).success).toBe(false);
  });
});

describe("PlanBranchesInputSchema", () => {
  it("normalises tags and trims text", () => {
    const [parsed] = PlanBranchesInputSchema.parse([
      { ...branch("b1"), title: " Schema ", tags: ["Data Model", "data-model"] },
    ]);
    expect(parsed).toMatchObject({ title: "Schema", tags: ["data-model"] });
  });

  it("rejects an invalid tag after normalising", () => {
    expect(PlanBranchesInputSchema.safeParse([{ ...branch("b1"), tags: ["a/b"] }]).success).toBe(
      false,
    );
  });
});
