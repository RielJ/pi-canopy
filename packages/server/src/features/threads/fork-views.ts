/**
 * `ForkGroupView`s of a parent thread for `thread.forks` (FR-8, FR-10): its `canopy.forks` groups in
 * creation order, each with one row per branch in group order.
 *
 * - `status` is the projection's `deriveStatus` (FR-12).
 * - `completion` is the branch's running or failed completion turn ({@link completionView}).
 * - `waitsOn` is the branch's `dependsOn` with titles, in order, without deleted or unknown ids. A
 *   dependency may sit anywhere in the root (FR-11), not only in this group.
 * - `pulled` is whether the parent's `pulledFrom` lists the branch (W10.2, W10.5).
 * - `summary` is shown once the branch is Done; `canReopen` is `reopenBlocker(…) === null`, the
 *   rule `POST /threads/:id/reopen` applies (W10.5).
 * - `canComplete` is `completionBlocker(row) === null`: the same rule `startCompletionInTx` applies,
 *   so the button is enabled exactly when `POST /threads/:id/complete` would start a turn.
 * - A branch whose row the projection does not hold yet, or that is deleted, has no row; `settled`
 *   and `total` count the rows shown, so the view always satisfies `ForkGroupViewSchema`.
 */
import {
  type ForkBranchView,
  type ForkGroup,
  type ForkGroupView,
  isSettledLifecycle,
} from "@pi-canopy/shared";
import { withCompletion } from "./completion-view";
import { completionBlocker, reopenBlocker } from "./lifecycle";
import type { ThreadProjection } from "./projection";

export function forkGroupViews(
  projection: Pick<ThreadProjection, "forkGroups" | "thread" | "status" | "runtime">,
  threadId: string,
): ForkGroupView[] {
  const pulledFrom = projection.thread(threadId)?.doc.pulledFrom ?? [];
  const groups = projection.forkGroups(threadId);
  return groups.map((group) => {
    const otherOpenGroup = groups.some((other) => other.state === "open" && other.id !== group.id);
    const branches: ForkBranchView[] = [];
    let settled = 0;
    for (const id of group.branchIds) {
      const row = projection.thread(id)?.doc;
      const status = projection.status(id);
      if (row === undefined || row.deletedAt !== undefined || status === undefined) continue;
      if (row.kind === "head") continue;
      if (isSettledLifecycle(row.lifecycle)) settled += 1;
      branches.push({
        id,
        title: row.title,
        kind: row.kind,
        status,
        canComplete: completionBlocker(row) === null,
        ...withCompletion(projection.runtime(id)),
        ...(row.lifecycle === "completed" && row.summary !== null ? { summary: row.summary } : {}),
        canReopen: reopenBlocker({ row, group, otherOpenGroup }) === null,
        pulled: pulledFrom.includes(id),
        waitsOn: row.dependsOn.flatMap((depId) => {
          const dep = projection.thread(depId)?.doc;
          return dep === undefined || dep.deletedAt !== undefined
            ? []
            : [{ id: depId, title: dep.title }];
        }),
      });
    }
    return {
      id: group.id,
      anchorEntryId: group.anchorEntryId,
      state: group.state,
      settled,
      total: branches.length,
      branches,
      ...splitView(group.split),
    };
  });
}

/** W10.4: the stored split state as the card shows it; nothing once the latest split succeeded. */
function splitView(split: ForkGroup["split"]): Pick<ForkGroupView, "split"> {
  if (split === undefined) return {};
  if (split.state === "running") return { split: { state: "running" } };
  return { split: { state: "failed", error: split.error, requestId: split.requestId } };
}
