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
import { shortIds } from "@pi-canopy/shared/threads/short-id";
import type { ThreadProjection } from "@/features/threads/views/projection";

export type PlanViewProjection = Pick<ThreadProjection, "thread" | "threads" | "status">;

/** Short ids over every live thread in every root (contract: computed across roots). */
export function liveShortIds(projection: Pick<ThreadProjection, "threads">): Map<string, string> {
  return shortIds(
    projection
      .threads()
      .filter((thread) => thread.doc.deletedAt === undefined)
      .map((thread) => thread.id),
  );
}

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
  if (threadId === undefined || liveDoc(projection, threadId) === undefined) return null;
  const shortId = ids.get(threadId);
  const status = projection.status(threadId);
  if (shortId === undefined || status === undefined) return null;
  return { id: threadId, shortId, status };
}

/** One plan's card. Pass `ids` from `liveShortIds` when rendering several plans. */
export function planView(
  projection: PlanViewProjection,
  plan: Plan,
  ids: ReadonlyMap<string, string> = liveShortIds(projection),
): PlanView {
  const base = {
    id: plan.id,
    threadId: plan.threadId,
    toolCallId: plan.toolCallId,
    createdAt: plan.createdAt,
    updatedAt: plan.updatedAt,
  };
  const branches = plan.branches.map((branch) => branchView(projection, ids, branch));
  switch (plan.state) {
    case "pending":
    case "discarded":
      return { ...base, state: plan.state, branches };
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
  return plans.map((plan) => planView(projection, plan, ids));
}
