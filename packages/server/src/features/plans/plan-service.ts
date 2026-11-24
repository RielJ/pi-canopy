/**
 * Plan changes (W12.2): Edit plan, Discard, Restore and Launch. Each runs inside the plan store's
 * `exclusive`, so a read-check-write never interleaves with another one.
 *
 * Launch creates one branch per plan branch through `BranchService.addBranch`, dependencies first,
 * with requestId `plan:<planId>:<key>`. `BranchRequests` remembers each, so a launch that stopped
 * halfway (crash, error) finds the branches it already made and creates no duplicates when it runs
 * again, whatever its own `requestId`.
 */
import type { Plan, PlanBranch } from "@pi-canopy/shared/threads/plan";
import type { BranchService } from "@/features/threads/forks/branches";
import type { ThreadProjection } from "@/features/threads/views/projection";
import type { PlanStore } from "./plan-store";

export type PlanResult =
  | { readonly kind: "ok"; readonly plan: Plan }
  | { readonly kind: "not_found"; readonly message: string }
  | { readonly kind: "conflict"; readonly message: string }
  | { readonly kind: "plan_launched"; readonly message: string };

export type PlanService = {
  update(input: { planId: string; branches: PlanBranch[] }): Promise<PlanResult>;
  discard(planId: string): Promise<PlanResult>;
  restore(planId: string): Promise<PlanResult>;
  launch(input: { planId: string; requestId: string }): Promise<PlanResult>;
};

const NOT_FOUND = { kind: "not_found", message: "No such plan" } as const;
const LAUNCHED = { kind: "plan_launched", message: "The plan was already launched" } as const;

/** The requestId of the branch Launch creates for `key`: one per plan branch, ever. */
export function launchRequestId(planId: string, key: string): string {
  return `plan:${planId}:${key}`;
}

/** Branches in an order where every branch comes after the branches it depends on. */
function dependenciesFirst(branches: readonly PlanBranch[]): PlanBranch[] {
  const byKey = new Map(branches.map((branch) => [branch.key, branch]));
  const done = new Set<string>();
  const ordered: PlanBranch[] = [];
  function visit(branch: PlanBranch): void {
    if (done.has(branch.key)) return;
    // The stored plan has no cycles (`PlanBranchesSchema`); marking first stops one anyway.
    done.add(branch.key);
    for (const dep of branch.dependsOn) {
      const next = dep.kind === "branch" ? byKey.get(dep.key) : undefined;
      if (next !== undefined) visit(next);
    }
    ordered.push(branch);
  }
  for (const branch of branches) visit(branch);
  return ordered;
}

export function createPlanService({
  plans,
  projection,
  branches,
  now = Date.now,
}: {
  plans: PlanStore;
  projection: Pick<ThreadProjection, "ready" | "thread">;
  branches: Pick<BranchService, "addBranch">;
  now?: () => number;
}): PlanService {
  /** A message when a thread dependency is not a live thread in the plan's root, else null. */
  function threadDependencyProblem(plan: Plan, branchList: readonly PlanBranch[]): string | null {
    const rootId = projection.thread(plan.threadId)?.doc.rootId;
    for (const branch of branchList) {
      for (const dep of branch.dependsOn) {
        if (dep.kind !== "thread") continue;
        const doc = projection.thread(dep.threadId)?.doc;
        if (doc === undefined || doc.deletedAt !== undefined || doc.rootId !== rootId) {
          return `"${branch.title}" depends on a thread that is not a live thread in this root`;
        }
      }
    }
    return null;
  }

  function change(planId: string, run: (plan: Plan) => Promise<PlanResult>): Promise<PlanResult> {
    return plans.exclusive(async () => {
      await projection.ready();
      const plan = plans.get(planId);
      return plan === undefined ? NOT_FOUND : run(plan);
    });
  }

  async function launchPending(
    plan: Extract<Plan, { state: "pending" }>,
    requestId: string,
  ): Promise<PlanResult> {
    const problem = threadDependencyProblem(plan, plan.branches);
    if (problem !== null) return { kind: "conflict", message: problem };
    const threadIds: Record<string, string> = {};
    for (const branch of dependenciesFirst(plan.branches)) {
      const dependsOn = branch.dependsOn.flatMap((dep) => {
        if (dep.kind === "thread") return [dep.threadId];
        const id = threadIds[dep.key];
        return id === undefined ? [] : [id];
      });
      const result = await branches.addBranch({
        parentId: plan.threadId,
        requestId: launchRequestId(plan.id, branch.key),
        title: branch.title,
        brief: branch.brief,
        mode: branch.mode,
        dependsOn,
        tags: branch.tags,
        autoStart: true,
        planId: plan.id,
      });
      switch (result.kind) {
        case "created":
        case "existing":
          threadIds[branch.key] = result.threadId;
          break;
        case "not_found":
          return { kind: "not_found", message: result.message };
        case "conflict":
        case "bad_request":
        case "cycle":
          return { kind: "conflict", message: result.message };
        default: {
          const exhaustive: never = result;
          return exhaustive;
        }
      }
    }
    const launched = await plans.put({
      ...plan,
      state: "launched",
      launched: { requestId, threadIds },
      updatedAt: now(),
    });
    return { kind: "ok", plan: launched };
  }

  return {
    update: ({ planId, branches: next }) =>
      change(planId, async (plan) => {
        if (plan.state === "launched") return LAUNCHED;
        if (plan.state === "discarded") {
          return { kind: "conflict", message: "Restore the plan before editing it" };
        }
        const problem = threadDependencyProblem(plan, next);
        if (problem !== null) return { kind: "conflict", message: problem };
        return {
          kind: "ok",
          plan: await plans.put({ ...plan, branches: next, updatedAt: now() }),
        };
      }),

    discard: (planId) =>
      change(planId, async (plan) => {
        if (plan.state === "launched") return LAUNCHED;
        if (plan.state === "discarded") return { kind: "ok", plan };
        return {
          kind: "ok",
          plan: await plans.put({ ...plan, state: "discarded", updatedAt: now() }),
        };
      }),

    restore: (planId) =>
      change(planId, async (plan) => {
        if (plan.state === "launched") return LAUNCHED;
        if (plan.state === "pending") return { kind: "ok", plan };
        return {
          kind: "ok",
          plan: await plans.put({ ...plan, state: "pending", updatedAt: now() }),
        };
      }),

    launch: ({ planId, requestId }) =>
      change(planId, async (plan) => {
        switch (plan.state) {
          case "launched":
            return plan.launched.requestId === requestId ? { kind: "ok", plan } : LAUNCHED;
          case "discarded":
            return { kind: "conflict", message: "Restore the plan before launching it" };
          case "pending":
            return launchPending(plan, requestId);
          default: {
            const exhaustive: never = plan;
            return exhaustive;
          }
        }
      }),
  };
}
