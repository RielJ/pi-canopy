import type { ForkBranchView, ForkGroupView } from "@pi-canopy/shared/api/views";
import { type ForkGroup, isSettledLifecycle } from "@pi-canopy/shared/threads/fork-group";
import { withCompletion } from "../views/completion-view";
import { completionBlocker, reopenBlocker } from "../lifecycle/lifecycle";
import type { ThreadProjection } from "../views/projection";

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
        ...replacedByOf(projection, row.replacedBy),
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

/** FR-R4: the live fresh branch that replaced a dropped branch, for the row's link. */
function replacedByOf(
  projection: Pick<ThreadProjection, "thread">,
  id: string | undefined,
): Pick<ForkBranchView, "replacedBy"> {
  const fresh = id === undefined ? undefined : projection.thread(id)?.doc;
  if (id === undefined || fresh === undefined || fresh.deletedAt !== undefined) return {};
  return { replacedBy: { id, title: fresh.title } };
}

/** W10.4: the stored split state as the card shows it; nothing once the latest split succeeded. */
function splitView(split: ForkGroup["split"]): Pick<ForkGroupView, "split"> {
  if (split === undefined) return {};
  if (split.state === "running") return { split: { state: "running" } };
  return { split: { state: "failed", error: split.error, requestId: split.requestId } };
}
