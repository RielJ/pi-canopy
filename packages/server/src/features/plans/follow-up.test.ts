import { type Plan, PlanSchema } from "@pi-canopy/shared/threads/plan";
import { describe, expect, it } from "vitest";
import { supersededByFollowUp } from "./follow-up";

const BRANCH = { key: "b1", title: "B1", brief: "Do it", mode: "discuss", dependsOn: [], tags: [] };

function plan(
  id: string,
  { state = "pending", autoLaunch }: { state?: "pending" | "discarded"; autoLaunch?: true } = {},
): Plan {
  return PlanSchema.parse({
    id,
    threadId: "t1",
    toolCallId: `call-${id}`,
    taskId: `task-${id}`,
    branches: [BRANCH],
    createdAt: 1,
    updatedAt: 1,
    state,
    ...(autoLaunch === undefined ? {} : { autoLaunch }),
  });
}

const PLANS = [
  plan("card"),
  plan("spawn", { autoLaunch: true }),
  plan("gone", { state: "discarded" }),
];

describe("supersededByFollowUp", () => {
  it.each(["feature_head", "plain_root", "sub_head", undefined] as const)(
    "discards the pending proposal a %s showed, not a spawn or a discarded plan",
    (role) => {
      expect(supersededByFollowUp(PLANS, role).map((p) => p.id)).toEqual(["card"]);
    },
  );

  it("keeps a driver's proposal: its launch_plan waits on the user's reply", () => {
    expect(supersededByFollowUp(PLANS, "driver")).toEqual([]);
  });
});
