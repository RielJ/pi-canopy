import type { Plan, PlanBranch } from "@pi-canopy/shared/threads/plan";
import { describe, expect, it } from "vitest";
import { fakeThread } from "@/features/threads/views/testing";
import { planViews, type PlanViewProjection } from "./plan-views";

function branch(key: string, title: string): PlanBranch {
  return { key, title, brief: "Do it.", mode: "build", dependsOn: [], tags: [] };
}

function plan(id: string, after?: string[]): Plan {
  return {
    id,
    threadId: "driver",
    toolCallId: `call-${id}`,
    taskId: `task-${id}`,
    state: "pending",
    branches: [branch("b1", `First node of ${id}`)],
    createdAt: 1,
    updatedAt: 1,
    ...(after === undefined ? {} : { after }),
  };
}

const root = fakeThread("root-a", { rootId: "root-a", title: "Schema tree" });
const node = fakeThread("node-a", { rootId: "root-a", title: "Schema" });
const threads = new Map([root, node].map((thread) => [thread.id, thread]));
const projection: PlanViewProjection = {
  thread: (id) => threads.get(id),
  threads: () => [...threads.values()],
  status: () => ({ kind: "building" }),
};

describe("planViews: after (multi-tree Grow FR-V4)", () => {
  it("names each plan it starts after: its tree once launched, else its first node", () => {
    const launched: Plan = {
      ...plan("p1"),
      state: "launched",
      launched: { requestId: "r", threadIds: { b1: "node-a" } },
    };
    const pending = plan("p2");
    const waiting = plan("p3", ["p1", "p2", "gone"]);
    const views = planViews(projection, [launched, pending, waiting]);
    expect(views[2]?.after).toEqual([
      { planId: "p1", title: "Schema tree" },
      { planId: "p2", title: "First node of p2" },
      { planId: "gone", title: "gone" },
    ]);
    expect(views[0]?.after).toBeUndefined();
  });
});
