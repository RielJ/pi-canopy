/**
 * Pending plans (W12): `canopy.plans`, one session-scoped member per plan id, plus
 * `canopy.planIndex`, a session singleton listing every plan id in creation order. Durable has no
 * scan on `Harness` (`scanDocuments` is on `Storage` only), so the index is how boot finds them.
 */
import { defineDoc, defineDocFamily } from "@earendil-works/pi-durable";
import type { Plan } from "@pi-canopy/shared/threads/plan";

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
