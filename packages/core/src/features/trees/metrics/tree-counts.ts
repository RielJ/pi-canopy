/** What canopy's own records count for a tree's metrics. A number nobody kept is null, never zero. */
import type { TreeId } from "@pi-canopy/shared/keys";
import type { TreeMetricsView } from "@pi-canopy/shared/metrics/tree-metrics";
import { z } from "zod";
import type { Store } from "@/features/store/store";

export type TreeCounts = Pick<
  TreeMetricsView,
  "failedChecks" | "reopenedNodes" | "blockedNodes" | "mergedNodes"
>;

const RowSchema = z.object({
  failedChecks: z.number().nullable(),
  reopenedNodes: z.number().nullable(),
  blockedNodes: z.number().nullable(),
  mergedNodes: z.number(),
});

export function createTreeCounts({ store }: { store: Store }): (treeId: TreeId) => TreeCounts {
  // `sum` is null without rows. `count(column)` leaves out nulls: one unknown node makes the
  // tree's number unknown.
  const query = `
    SELECT
      (SELECT sum(result = 'failed') FROM landing_checks JOIN threads ON threads.id = thread_id
        WHERE tree_id = :tree AND result IN ('passed', 'failed')) AS failedChecks,
      CASE WHEN count(was_reopened) = count(*) THEN sum(was_reopened) END AS reopenedNodes,
      CASE WHEN count(was_blocked) = count(*) THEN sum(was_blocked) END AS blockedNodes,
      (SELECT count(*) FROM worktrees
        WHERE tree_id = :tree AND kind = 'edit' AND landed_at IS NOT NULL) AS mergedNodes
    FROM threads WHERE tree_id = :tree`;
  return (treeId) => RowSchema.parse(store.db.prepare(query).get({ tree: treeId }));
}
