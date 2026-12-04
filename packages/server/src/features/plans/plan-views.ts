/**
 * Plan cards as the web shows them (W12.2–3, `PlanViewSchema`): thread dependencies carry the
 * thread's short id and title (null once deleted), and a launched plan's branches carry their live
 * thread (null once deleted).
 */
import type {
  LaunchedPlanBranchView,
  PlanBranchView,
  PlanDependencyView,
  PlanView,
} from "@pi-canopy/shared/api/views";
import type { Plan, PlanBranch } from "@pi-canopy/shared/threads/plan";
import { livePlanWarnings } from "@/features/threads/forks/propose-threads";
import type { ThreadProjection } from "@/features/threads/views/projection";
import { liveShortIds } from "@/features/threads/views/short-ids";
import { planTitle } from "./plan-after";

export type PlanViewProjection = Pick<ThreadProjection, "thread" | "threads" | "status">;

function liveDoc(projection: PlanViewProjection, id: string) {
  const doc = projection.thread(id)?.doc;
  return doc === undefined || doc.deletedAt !== undefined ? undefined : doc;
}

function branchView(
  projection: PlanViewProjection,
  ids: ReadonlyMap<string, string>,
  branch: PlanBranch,
): PlanBranchView {
  return {
    ...branch,
    dependsOn: branch.dependsOn.map((dep): PlanDependencyView => {
      if (dep.kind === "branch") return dep;
      const doc = liveDoc(projection, dep.threadId);
      return {
        kind: "thread",
        threadId: dep.threadId,
        shortId: doc === undefined ? null : (ids.get(dep.threadId) ?? null),
        title: doc === undefined ? null : doc.title,
      };
    }),
  };
}

function launchedThread(
  projection: PlanViewProjection,
  ids: ReadonlyMap<string, string>,
  threadId: string | undefined,
): LaunchedPlanBranchView["thread"] {
  const doc = threadId === undefined ? undefined : liveDoc(projection, threadId);
  if (threadId === undefined || doc === undefined) return null;
  const shortId = ids.get(threadId);
  const status = projection.status(threadId);
  if (shortId === undefined || status === undefined) return null;
  return { id: threadId, rootId: doc.rootId, shortId, status };
}

/** FR-V4: the plans `plan` starts after, named. A plan `planOf` cannot find reads as its id. */
function afterView(
  projection: PlanViewProjection,
  plan: Plan,
  planOf: (id: string) => Plan | undefined,
): Pick<PlanView, "after"> {
  if (plan.after === undefined) return {};
  return {
    after: plan.after.map((planId) => {
      const other = planOf(planId);
      return { planId, title: other === undefined ? planId : planTitle(other, projection) };
    }),
  };
}

/**
 * One plan's card. Pass `ids` from `liveShortIds` when rendering several plans, and `planOf` to
 * name the plans it starts after.
 */
export function planView(
  projection: PlanViewProjection,
  plan: Plan,
  {
    ids = liveShortIds(projection),
    planOf = () => undefined,
  }: {
    ids?: ReadonlyMap<string, string>;
    planOf?: (id: string) => Plan | undefined;
  } = {},
): PlanView {
  const base = {
    id: plan.id,
    threadId: plan.threadId,
    toolCallId: plan.toolCallId,
    createdAt: plan.createdAt,
    updatedAt: plan.updatedAt,
    ...afterView(projection, plan, planOf),
  };
  const branches = plan.branches.map((branch) => branchView(projection, ids, branch));
  switch (plan.state) {
    case "pending": {
      const warnings = livePlanWarnings({ branches: plan.branches, projection });
      return {
        ...base,
        state: "pending",
        branches,
        ...(warnings.length === 0 ? {} : { warnings }),
      };
    }
    case "discarded":
      return { ...base, state: "discarded", branches };
    case "launched":
      return {
        ...base,
        state: "launched",
        branches: branches.map((branch) => ({
          ...branch,
          thread: launchedThread(projection, ids, plan.launched.threadIds[branch.key]),
        })),
      };
    default: {
      const exhaustive: never = plan;
      return exhaustive;
    }
  }
}

/** The cards of every plan in `plans`, in order. */
export function planViews(projection: PlanViewProjection, plans: readonly Plan[]): PlanView[] {
  const ids = liveShortIds(projection);
  const byId = new Map(plans.map((plan) => [plan.id, plan]));
  return plans.map((plan) => planView(projection, plan, { ids, planOf: (id) => byId.get(id) }));
}
