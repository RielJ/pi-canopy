import {
  DiscardPlanRequestSchema,
  LaunchPlanRequestSchema,
  PlanResponseSchema,
  RestorePlanRequestSchema,
  UpdatePlanRequestSchema,
  type ApiError,
} from "@pi-canopy/shared/api/endpoints";
import type {
  LaunchedPlanBranchView,
  PlanBranchView,
  PlanDependencyView,
  PlanView,
} from "@pi-canopy/shared/api/views";
import { PlanBranchesInputSchema } from "@pi-canopy/shared/threads/plan";
import { http, HttpResponse, type AnyHandler } from "msw";

type PendingPlanView = Extract<PlanView, { state: "pending" }>;

export function planBranch(overrides: Partial<PlanBranchView> & { key: string }): PlanBranchView {
  return {
    title: `Branch ${overrides.key}`,
    brief: "Do the work and report back.",
    mode: "build",
    dependsOn: [],
    tags: [],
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
      planBranch({ key: "b2", title: "Plan card UI", mode: "discuss", tags: ["web", "ui"] }),
      planBranch({
        key: "b3",
        title: "Wire Launch to the server",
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
      shortId: `${branch.key}aa`,
      status: { kind: "idle" },
    },
  }));
  return { ...plan, state: "launched", branches, updatedAt: Date.now() };
}

function apiError(status: number, code: ApiError["error"]["code"], message: string) {
  return HttpResponse.json({ error: { code, message } } satisfies ApiError, { status });
}

/**
 * msw handlers for the W12 plan mutations over `threadPlans` (from `createMockApi`'s state). Each
 * change is pushed as `thread.plans`. Launch is idempotent per `requestId` and answers 409
 * `plan_launched` to a different one, like the server.
 */
export function plansHandlers({
  threadPlans,
  wait,
  pushPlans,
}: {
  threadPlans: Record<string, PlanView[]>;
  wait: () => Promise<unknown>;
  pushPlans: (threadId: string) => void;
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
    return HttpResponse.json(PlanResponseSchema.parse({ plan: next }));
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
    http.put("/api/plans/:id", async ({ request, params }) => {
      await wait();
      const body = UpdatePlanRequestSchema.safeParse(await request.json());
      if (!body.success) return apiError(400, "bad_request", body.error.message);
      const plan = find(params.id);
      if (plan === undefined) return apiError(404, "not_found", "No such plan");
      if (plan.state === "launched") return apiError(409, "plan_launched", "Plan already launched");
      if (plan.state === "discarded") return apiError(409, "conflict", "Plan is discarded");
      const branches = PlanBranchesInputSchema.parse(body.data.branches).map((branch) => ({
        ...branch,
        dependsOn: branch.dependsOn.map((dep) =>
          dep.kind === "branch" ? dep : threadDependency(plan, dep.threadId),
        ),
      }));
      return replace({ ...plan, branches, updatedAt: Date.now() });
    }),
    http.post("/api/plans/:id/launch", async ({ request, params }) => {
      await wait();
      const body = LaunchPlanRequestSchema.safeParse(await request.json());
      if (!body.success) return apiError(400, "bad_request", body.error.message);
      const plan = find(params.id);
      if (plan === undefined) return apiError(404, "not_found", "No such plan");
      if (plan.state === "discarded") return apiError(409, "conflict", "Plan is discarded");
      if (plan.state === "launched") {
        return launches.get(plan.id) === body.data.requestId
          ? HttpResponse.json(PlanResponseSchema.parse({ plan }))
          : apiError(409, "plan_launched", "Plan already launched");
      }
      launches.set(plan.id, body.data.requestId);
      return replace(launchPlan(plan));
    }),
    ...(["discard", "restore"] as const).map((action) =>
      http.post(`/api/plans/:id/${action}`, async ({ request, params }) => {
        await wait();
        const schema = action === "discard" ? DiscardPlanRequestSchema : RestorePlanRequestSchema;
        const body = schema.safeParse(await request.json());
        if (!body.success) return apiError(400, "bad_request", body.error.message);
        const plan = find(params.id);
        if (plan === undefined) return apiError(404, "not_found", "No such plan");
        if (plan.state === "launched") {
          return apiError(409, "plan_launched", "Plan already launched");
        }
        return replace({
          ...plan,
          state: action === "discard" ? "discarded" : "pending",
          updatedAt: Date.now(),
        });
      }),
    ),
  ];
}
