/**
 * `GET /tracker` (W11.1): every live thread across roots, one row each. Default order: status rank
 * (`THREAD_STATUS_PRECEDENCE`, FR-12), then newest activity.
 */
import type { TrackerRow } from "@pi-canopy/shared/api/views";
import { threadAutoStart, threadTags } from "@pi-canopy/shared/threads/thread-fields";
import { THREAD_STATUS_PRECEDENCE } from "@pi-canopy/shared/threads/thread-status";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import type { ProjectedThread, ThreadProjection } from "./projection";
import { liveShortIds, shortIdOf } from "./short-ids";
import { byLastActivity, isArchivedInTree, isLive, statusOf } from "./views";

const RANK = new Map<string, number>(THREAD_STATUS_PRECEDENCE.map((kind, i) => [kind, i]));

/**
 * Short ids of `doc`'s dependencies that are not Done, in `dependsOn` order. Dropped and deleted
 * dependencies never block (FR-11), so they are left out.
 */
export function waitsOn(
  projection: ThreadProjection,
  doc: ThreadDoc,
  shortIds: ReadonlyMap<string, string>,
): string[] {
  return doc.dependsOn.flatMap((id) => {
    const dep = projection.thread(id);
    if (dep === undefined || !isLive(dep)) return [];
    if (dep.doc.lifecycle === "completed" || dep.doc.lifecycle === "dropped") return [];
    return [shortIdOf(shortIds, id)];
  });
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
    status: statusOf(projection, thread.id),
    tags: [...threadTags(doc)],
    waitsOn: waitsOn(projection, doc, shortIds),
    autoStart: threadAutoStart(doc),
    createdAt: doc.createdAt,
    lastActivityAt: thread.lastActivityAt,
  };
}

function rankOf(row: TrackerRow): number {
  return RANK.get(row.status.kind) ?? RANK.size;
}

export function listTracker(
  projection: ThreadProjection,
  { rootId, archived = false }: { rootId?: string | undefined; archived?: boolean | undefined },
): TrackerRow[] {
  const shortIds = liveShortIds(projection);
  return projection
    .threads()
    .filter(
      (thread) =>
        isLive(thread) &&
        (rootId === undefined || thread.doc.rootId === rootId) &&
        (archived || !isArchivedInTree(projection, thread)),
    )
    .map((thread) => trackerRow(projection, thread, shortIds))
    .toSorted((a, b) => rankOf(a) - rankOf(b) || byLastActivity(a, b));
}
