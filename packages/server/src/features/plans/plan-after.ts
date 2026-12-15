/**
 * Multi-tree Grow FR-W2, FR-W3: the trees a driver plan waits for (`Plan.after`), checked at
 * launch. Every entry must be a launched plan of the same driver whose tree is live. A merged
 * tree is done, so it is left out. Because a blocker must be launched first, waits never cycle.
 */
import type { Plan } from "@pi-canopy/shared/threads/plan";
import type { ThreadProjection } from "@/features/threads/views/projection";
import type { PlanStore } from "./plan-store";

type Projection = Pick<ThreadProjection, "thread">;

/** The root a launched plan's nodes went into. */
export function launchedRootOf(plan: Plan, projection: Projection): string | undefined {
  if (plan.state !== "launched") return undefined;
  if (plan.launched.piRootId !== undefined) return plan.launched.piRootId;
  return Object.values(plan.launched.threadIds)
    .map((id) => projection.thread(id)?.doc.rootId)
    .find((id) => id !== undefined);
}

/** A plan's name: its tree's title once launched, else its first node's, else its id. */
export function planTitle(plan: Plan, projection: Projection): string {
  const rootId = launchedRootOf(plan, projection);
  const title = rootId === undefined ? undefined : projection.thread(rootId)?.doc.title;
  return title ?? plan.branches[0]?.title ?? plan.id;
}

/** A plan in a refusal: its title and its id. */
function planLabel(plan: Plan, projection: Projection): string {
  return `"${planTitle(plan, projection)}" (${plan.id})`;
}

/** The root ids `plan` waits for, or the message that refuses its launch. */
export function planBlockers({
  plan,
  plans,
  projection,
}: {
  plan: Plan;
  plans: Pick<PlanStore, "get">;
  projection: Projection;
}): { readonly waitsOn: string[] } | { readonly message: string } {
  const waitsOn: string[] = [];
  for (const id of plan.after ?? []) {
    const other = plans.get(id);
    if (other === undefined || other.threadId !== plan.threadId) {
      return { message: `after: ${id} is not a plan of this driver.` };
    }
    const label = planLabel(other, projection);
    if (other.state === "pending") {
      return { message: `Launch ${label} first: this plan waits for its tree.` };
    }
    if (other.state === "discarded") {
      return { message: `This plan waits for ${label}, which was discarded.` };
    }
    const rootId = launchedRootOf(other, projection);
    const root = rootId === undefined ? undefined : projection.thread(rootId)?.doc;
    if (rootId === undefined || root === undefined || root.deletedAt !== undefined) {
      return { message: `This plan waits for ${label}, whose tree is gone.` };
    }
    if (root.mergeState === "merged") continue;
    if (root.closed !== undefined) {
      return { message: `This plan waits for ${label}, whose tree was closed.` };
    }
    waitsOn.push(rootId);
  }
  return { waitsOn };
}
