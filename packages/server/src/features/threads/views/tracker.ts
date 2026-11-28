/**
 * `GET /tracker` (W11.1): every live thread across roots, one row each. Default order:
 * {@link TRACKER_STATUS_ORDER}, then newest activity. The web sorts the same way.
 */
import type { TrackerRow } from "@pi-canopy/shared/api/views";
import { threadAutoStart, threadTags } from "@pi-canopy/shared/threads/thread-fields";
import type { ThreadStatusKind } from "@pi-canopy/shared/threads/thread-status";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import { isBlockingDependency } from "../lifecycle/derive-status";
import type { ProjectedThread, ThreadProjection } from "./projection";
import { liveShortIds, shortIdOf } from "./short-ids";
import {
  archivedAncestorOf,
  byLastActivity,
  closedViewOf,
  inScope,
  isArchivedInTree,
  isLive,
  type ListScope,
  statusOf,
} from "./views";

/**
 * Tracker rank. Active statuses come first in FR-12 order, then idle, then the settled ones (Done,
 * Merged, Dropped, Archived). This is not `THREAD_STATUS_PRECEDENCE`: that list puts the settled statuses
 * first, because they win when status is derived. `completing` and `checking` are running states,
 * so they sit with `building`; `checks_queued` sits with `queued`, and the two parked asks with
 * `waiting`.
 */
export const TRACKER_STATUS_ORDER = [
  "completing",
  "checking",
  "building",
  "discussing",
  "splitting",
  "queued",
  "checks_queued",
  "failed",
  "waiting",
  "waiting_on_node",
  "waiting_on_parent",
  "needs_you",
  "behind_dep",
  "waiting_on_sibling",
  "ready",
  "idle",
  "done",
  "merged",
  "dropped",
  "archived",
] as const satisfies readonly ThreadStatusKind[];

const RANK: ReadonlyMap<ThreadStatusKind, number> = new Map(
  TRACKER_STATUS_ORDER.map((kind, i) => [kind, i]),
);

/**
 * Short ids of `doc`'s dependencies that are not Done, in `dependsOn` order. Dropped and deleted
 * dependencies never block (FR-11), so they are left out.
 */
export function waitsOn(
  projection: ThreadProjection,
  doc: ThreadDoc,
  shortIds: ReadonlyMap<string, string>,
): string[] {
  return doc.dependsOn.flatMap((id) =>
    isBlockingDependency(projection.thread(id)?.doc) ? [shortIdOf(shortIds, id)] : [],
  );
}

function trackerRow(
  projection: ThreadProjection,
  thread: ProjectedThread,
  shortIds: ReadonlyMap<string, string>,
): TrackerRow {
  const doc = thread.doc;
  const root = projection.thread(doc.rootId);
  return {
    id: thread.id,
    shortId: shortIdOf(shortIds, thread.id),
    rootId: doc.rootId,
    rootTitle: root?.doc.title ?? "",
    parentId: doc.parentId,
    kind: doc.kind,
    title: doc.title,
    mode: doc.mode,
    lifecycle: doc.lifecycle,
    archived: doc.archived,
    ...archivedAncestorOf(projection, thread),
    ...closedViewOf(projection, thread),
    status: statusOf(projection, thread.id),
    tags: [...threadTags(doc)],
    waitsOn: waitsOn(projection, doc, shortIds),
    autoStart: threadAutoStart(doc),
    messageCount: thread.messageCount,
    createdAt: doc.createdAt,
    lastActivityAt: thread.lastActivityAt,
  };
}

function rankOf(row: TrackerRow): number {
  return RANK.get(row.status.kind) ?? RANK.size;
}

export function listTracker(
  projection: ThreadProjection,
  { archived = false, ...scope }: ListScope & { archived?: boolean | undefined },
): TrackerRow[] {
  const shortIds = liveShortIds(projection);
  return projection
    .threads()
    .filter(
      (thread) =>
        isLive(thread) &&
        inScope(projection, thread, scope) &&
        (archived || !isArchivedInTree(projection, thread)),
    )
    .map((thread) => trackerRow(projection, thread, shortIds))
    .toSorted((a, b) => rankOf(a) - rankOf(b) || byLastActivity(a, b));
}
