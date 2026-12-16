import type {
  LaunchedPlanBranchView,
  PendingPlanView,
  PlanBranchView,
  PlanDependencyView,
  PlanView,
} from "@pi-canopy/shared/contract/plans/plan-view";
import { PlanBranchesInputSchema } from "@pi-canopy/shared/contract/plans/plan";
import { type AnyHandler } from "msw";
import { mockContractRoute, mockError } from "./mock-route";

export function planBranch(overrides: Partial<PlanBranchView> & { key: string }): PlanBranchView {
  const mode = overrides.mode ?? "build";
  return {
    title: `Branch ${overrides.key}`,
    brief: "Do the work and report back.",
    mode,
    dependsOn: [],
    tags: [],
    // Thread-structure FR-P2: a build node owns paths, disjoint from its parallel siblings.
    ...(mode === "build" ? { owns: [`packages/${overrides.key}`] } : {}),
    ...overrides,
  };
}

/** A pending plan with three branches; the last waits on the first and on a live thread. */
export function pendingPlan(overrides: Partial<Omit<PendingPlanView, "state">> = {}): PlanView {
  return {
    id: "plan-1",
    threadId: "thread-1",
    toolCallId: "call-plan-1",
    createdAt: Date.UTC(2026, 10, 20),
    updatedAt: Date.UTC(2026, 10, 20),
    branches: [
      planBranch({
        key: "b1",
        title: "Schema and migration",
        brief: "Add the `plans` table and a migration in `packages/server/src/db.ts`.",
        tags: ["db"],
      }),
      planBranch({
        key: "b2",
        title: "Plan card UI",
        brief: "Sketch the card that lists each branch with its brief, mode and tags.",
        mode: "discuss",
        tags: ["web", "ui"],
      }),
      planBranch({
        key: "b3",
        title: "Wire Launch to the server",
        brief: "Call `POST /plans/:id/launch` and open each new thread from the card.",
        dependsOn: [
          { kind: "branch", key: "b1" },
          { kind: "thread", threadId: "thread-2", shortId: "a1b2", title: "Auth refactor" },
        ],
      }),
    ],
    ...overrides,
    state: "pending",
  };
}

/** The launched form of a plan: each branch gets a new idle thread `<planId>-<key>`. */
export function launchPlan(plan: PlanView): PlanView {
  const branches: LaunchedPlanBranchView[] = plan.branches.map((branch) => ({
    ...branch,
    thread: {
      id: `${plan.id}-${branch.key}`,
      rootId: plan.threadId,
      shortId: `${branch.key}aa`,
      status: { kind: "idle" },
    },
  }));
  return { ...plan, state: "launched", branches, updatedAt: Date.now() };
}

const noSuchPlan = () => mockError({ status: 404, code: "not_found", message: "No such plan" });
const planLaunched = () =>
  mockError({ status: 409, code: "plan_launched", message: "Plan already launched" });
const planDiscarded = () =>
  mockError({ status: 409, code: "conflict", message: "Plan is discarded" });

/**
 * msw handlers for the W12 plan mutations over `threadPlans` (from `createMockApi`'s state). Each
 * change is pushed as `thread.plans`. Launch is idempotent per `requestId` and answers 409
 * `plan_launched` to a different one, like the server.
 */
export function plansHandlers({
  threadPlans,
  wait,
  pushPlans,
  afterLaunch,
}: {
  threadPlans: Record<string, PlanView[]>;
  wait: () => Promise<unknown>;
  pushPlans: (threadId: string) => void;
  /** Optional deterministic demo effect, run only on the first successful launch. */
  afterLaunch?: (plan: PlanView) => void;
}): AnyHandler[] {
  const launches = new Map<string, string>();
  const find = (id: unknown): PlanView | undefined =>
    Object.values(threadPlans)
      .flat()
      .find((plan) => plan.id === String(id));
  const replace = (next: PlanView) => {
    const list = threadPlans[next.threadId] ?? [];
    threadPlans[next.threadId] = list.map((plan) => (plan.id === next.id ? next : plan));
    pushPlans(next.threadId);
    return { plan: next };
  };
  /** A thread dependency as the card shows it; the mock knows only the ones already on the plan. */
  const threadDependency = (plan: PlanView, threadId: string): PlanDependencyView =>
    plan.branches
      .flatMap((branch) => branch.dependsOn)
      .find((dep) => dep.kind === "thread" && dep.threadId === threadId) ?? {
      kind: "thread",
      threadId,
      shortId: threadId.slice(0, 4),
      title: threadId,
    };

  return [
    mockContractRoute("updatePlan", async ({ body, params }) => {
      await wait();
      const plan = find(params.id);
      if (plan === undefined) return noSuchPlan();
      if (plan.state === "launched") return planLaunched();
      if (plan.state === "discarded") return planDiscarded();
      const branches = PlanBranchesInputSchema.parse(body.branches).map((branch) => ({
        ...branch,
        dependsOn: branch.dependsOn.map((dep) =>
          dep.kind === "branch" ? dep : threadDependency(plan, dep.threadId),
        ),
      }));
      return replace({ ...plan, branches, updatedAt: Date.now() });
    }),
    mockContractRoute("launchPlan", async ({ body, params }) => {
      await wait();
      const plan = find(params.id);
      if (plan === undefined) return noSuchPlan();
      if (plan.state === "discarded") return planDiscarded();
      if (plan.state === "launched") {
        return launches.get(plan.id) === body.requestId ? { plan } : planLaunched();
      }
      // W12.6: like the server, a plan with warnings launches only when the user confirmed them.
      const unconfirmed = (plan.warnings ?? []).filter(
        (warning) => !(body.confirmedWarnings ?? []).includes(warning),
      );
      if (unconfirmed.length > 0) {
        return mockError({
          status: 409,
          code: "conflict",
          message: `Launch anyway to accept: ${unconfirmed.join("; ")}`,
        });
      }
      launches.set(plan.id, body.requestId);
      const launched = launchPlan(plan);
      afterLaunch?.(launched);
      return replace(launched);
    }),
    ...(
      [
        ["discardPlan", "discarded"],
        ["restorePlan", "pending"],
      ] as const
    ).map(([name, state]) =>
      mockContractRoute(name, async ({ params }) => {
        await wait();
        const plan = find(params.id);
        if (plan === undefined) return noSuchPlan();
        if (plan.state === "launched") return planLaunched();
        return replace({ ...plan, state, updatedAt: Date.now() });
      }),
    ),
  ];
}
