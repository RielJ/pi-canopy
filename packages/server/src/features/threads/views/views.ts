import type { ChatListItem, RootSummary } from "@pi-canopy/shared/api/views";
import type { RunSettingsView } from "@pi-canopy/shared/threads/run-settings";
import {
  threadAutoStart,
  threadSuggestedTags,
  threadTags,
} from "@pi-canopy/shared/threads/thread-fields";
import type { ThreadStatus } from "@pi-canopy/shared/threads/thread-status";
import { withCompletion } from "./completion-view";
import type { ProjectedThread, ThreadProjection } from "./projection";
import { liveShortIds, shortIdOf } from "./short-ids";
import { effectiveSettings } from "../run-settings";

export function isLive(thread: ProjectedThread): boolean {
  return thread.doc.deletedAt === undefined;
}

/** Archive hides a thread and its subtree (spec §3): archived itself or under an archived ancestor. */
export function isArchivedInTree(projection: ThreadProjection, thread: ProjectedThread): boolean {
  const seen = new Set<string>();
  let current: ProjectedThread | undefined = thread;
  while (current !== undefined && !seen.has(current.id)) {
    if (current.doc.archived) return true;
    seen.add(current.id);
    const parentId: string | null = current.doc.parentId;
    current = parentId === null ? undefined : projection.thread(parentId);
  }
  return false;
}

/**
 * Newest activity first; ties by newest creation, then by newest id (ids are increasing decimal
 * strings), so the order is total.
 */
export function byLastActivity<T extends { lastActivityAt: number; createdAt: number; id: string }>(
  a: T,
  b: T,
): number {
  return (
    b.lastActivityAt - a.lastActivityAt ||
    b.createdAt - a.createdAt ||
    b.id.localeCompare(a.id, "en", { numeric: true })
  );
}

function activityOf(thread: ProjectedThread) {
  return { id: thread.id, createdAt: thread.doc.createdAt, lastActivityAt: thread.lastActivityAt };
}

export function statusOf(projection: ThreadProjection, id: string): ThreadStatus {
  const status = projection.status(id);
  if (status === undefined) throw new Error(`thread ${id} left the projection`);
  return status;
}

/**
 * `global` is the global level of the run settings (W10.3); the row shows the effective values.
 * `shortIds` is `liveShortIds(projection)`; pass it when building many rows.
 */
export function chatListItem(
  projection: ThreadProjection,
  thread: ProjectedThread,
  global: RunSettingsView,
  shortIds: ReadonlyMap<string, string> = liveShortIds(projection),
): ChatListItem {
  const { doc } = thread;
  const { queuedMessage } = projection.runtime(thread.id);
  return {
    id: thread.id,
    shortId: shortIdOf(shortIds, thread.id),
    rootId: doc.rootId,
    parentId: doc.parentId,
    kind: doc.kind,
    title: doc.title,
    mode: doc.mode,
    lifecycle: doc.lifecycle,
    archived: doc.archived,
    messageCount: thread.messageCount,
    status: statusOf(projection, thread.id),
    ...withCompletion(projection.runtime(thread.id)),
    ...(doc.brief === null ? {} : { brief: doc.brief }),
    ...(queuedMessage === null ? {} : { queuedMessage }),
    dependsOn: doc.dependsOn,
    pulledFrom: doc.pulledFrom ?? [],
    settings: effectiveSettings(projection, thread, global),
    tags: [...threadTags(doc)],
    suggestedTags: [...threadSuggestedTags(doc)],
    autoStart: threadAutoStart(doc),
    lastActivityAt: thread.lastActivityAt,
  };
}

/** `GET /threads` (FR-33): live threads, archived subtrees only on request, newest activity first. */
export function listThreads(
  projection: ThreadProjection,
  { rootId, archived = false }: { rootId?: string | undefined; archived?: boolean | undefined },
  global: RunSettingsView,
): ChatListItem[] {
  const shortIds = liveShortIds(projection);
  return projection
    .threads()
    .filter(
      (thread) =>
        isLive(thread) &&
        (rootId === undefined || thread.doc.rootId === rootId) &&
        (archived || !isArchivedInTree(projection, thread)),
    )
    .toSorted((a, b) => byLastActivity(activityOf(a), activityOf(b)))
    .map((thread) => chatListItem(projection, thread, global, shortIds));
}

/** One root with its summary counts. Undefined when `rootId` is not a live HEAD. */
export function rootSummary(projection: ThreadProjection, rootId: string): RootSummary | undefined {
  const root = projection.thread(rootId);
  if (root === undefined || !isLive(root) || root.doc.kind !== "head") return undefined;
  const repo = root.doc.repo;
  if (repo === undefined) return undefined;
  const members = projection
    .threads()
    .filter((thread) => isLive(thread) && thread.doc.rootId === rootId);
  const statusCounts: RootSummary["statusCounts"] = {};
  let lastActivityAt = root.lastActivityAt;
  for (const member of members) {
    const kind = statusOf(projection, member.id).kind;
    statusCounts[kind] = (statusCounts[kind] ?? 0) + 1;
    lastActivityAt = Math.max(lastActivityAt, member.lastActivityAt);
  }
  return {
    id: root.id,
    title: root.doc.title,
    repo,
    baseShortSha: repo.baseSha.slice(0, 7),
    createdAt: root.doc.createdAt,
    lastActivityAt,
    threadCount: members.length,
    statusCounts,
    ...(root.doc.system === undefined ? {} : { system: root.doc.system }),
  };
}

/** `GET /roots`: live roots, newest activity first. */
export function listRoots(projection: ThreadProjection): RootSummary[] {
  return projection
    .threads()
    .flatMap((thread) => {
      const summary = rootSummary(projection, thread.id);
      return summary === undefined ? [] : [summary];
    })
    .toSorted(byLastActivity);
}
