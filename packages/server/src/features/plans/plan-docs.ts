/**
 * Pending plans (W12): `canopy.plans`, one session-scoped member per plan id, plus
 * `canopy.planIndex`, a session singleton listing every plan id in creation order. Durable has no
 * scan on `Harness` (`scanDocuments` is on `Storage` only), so the index is how boot finds them.
 */
import type { Context } from "@earendil-works/chord/context";
import { defineDoc, defineDocFamily, type DocumentReader } from "@earendil-works/pi-durable";
import { type Plan, type PlanBranch, PlanSchema } from "@pi-canopy/shared/threads/plan";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";

const alwaysCheckpoint = (): boolean => true;

/** The member wraps the plan so a commit can replace the whole union value with one assignment. */
export type PlanDoc = { plan: Plan };

export const PlanDocs = defineDocFamily<PlanDoc, PlanDoc>({
  kind: "canopy.plans",
  version: 1,
  scope: "session",
  family: true,
  initial: (seed) => seed,
  checkpointWhen: alwaysCheckpoint,
});

export type PlanIndexDoc = { planIds: string[] };

export const PlanIndex = defineDoc<PlanIndexDoc>({
  kind: "canopy.planIndex",
  version: 1,
  scope: "session",
  initial: () => ({ planIds: [] }),
  checkpointWhen: alwaysCheckpoint,
});

/** The launched plan branch that created `threadId`; undefined for a hand-made thread. */
export async function planBranchOf(
  read: DocumentReader,
  input: { readonly threadId: string; readonly thread: ThreadDoc },
  context: Context,
): Promise<PlanBranch | undefined> {
  if (input.thread.planId === undefined) return undefined;
  const stored = await read.snapshot(PlanDocs, input.thread.planId, context);
  const plan = PlanSchema.safeParse(stored?.plan);
  return plan.success ? launchedBranch(plan.data, input.threadId) : undefined;
}

/** The branch of a launched `plan` that created `threadId`; undefined when none did. */
export function launchedBranch(plan: Plan, threadId: string): PlanBranch | undefined {
  if (plan.state !== "launched") return undefined;
  const { threadIds } = plan.launched;
  return plan.branches.find((branch) => threadIds[branch.key] === threadId);
}
