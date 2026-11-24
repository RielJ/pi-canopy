/**
 * The project registry (loop factory spec §6.1): `canopy.projects`, one session singleton holding
 * every project record, removed ones included, plus the `requestId` of each add so a replayed add
 * returns the same project. Same pattern as `PlanIndex` (`features/plans/plan-docs.ts`).
 */
import { defineDoc } from "@earendil-works/pi-durable";
import type { Project } from "@pi-canopy/shared/projects/project";

export type ProjectsDoc = {
  /** Every project in creation order. A removed project keeps its row with `removedAt`. */
  projects: Project[];
  /** Add `requestId` to the project id it created or restored. */
  addRequests: Record<string, string>;
  /**
   * Project id to the thread ids its Remove tombstoned (FR-P7), so restoring clears those and not a
   * thread deleted on its own. Absent in documents written before Remove existed.
   */
  tombstones?: Record<string, string[]>;
};

export const ProjectsDocs = defineDoc<ProjectsDoc>({
  kind: "canopy.projects",
  version: 1,
  scope: "session",
  initial: () => ({ projects: [], addRequests: {}, tombstones: {} }),
  checkpointWhen: () => true,
});
