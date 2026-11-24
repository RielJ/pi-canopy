import type {
  ChatListItem,
  DriverProgress,
  DriverView,
  FeatureRootView,
  RootSummary,
} from "@pi-canopy/shared/api/views";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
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
import { isDriver } from "@/features/improve/start";
import { isFeatureRoot } from "@/features/feature-roots/is-feature-root";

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

/** The `projectId` on a thread's root row; undefined for a pre-LF root (loop factory FR-P3). */
export function projectIdOf(
  projection: ThreadProjection,
  thread: ProjectedThread,
): string | undefined {
  return projection.thread(thread.doc.rootId)?.doc.projectId;
}

/** A list scope (FR-P4): one root, the roots of one project, or both; every thread when empty. */
export type ListScope = {
  readonly rootId?: string | undefined;
  readonly projectId?: string | undefined;
};

/** Whether `thread` is inside `scope`. */
export function inScope(
  projection: ThreadProjection,
  thread: ProjectedThread,
  { rootId, projectId }: ListScope,
): boolean {
  return (
    (rootId === undefined || thread.doc.rootId === rootId) &&
    (projectId === undefined || projectIdOf(projection, thread) === projectId)
  );
}

/**
 * The FR-P5 "needs you" count of each project: live threads outside archived subtrees whose status
 * is `needs_you`, the same threads the Chats badge counts. Pre-LF roots count for no project.
 */
export function needsYouByProject(projection: ThreadProjection): Map<string, number> {
  const counts = new Map<string, number>();
  for (const thread of projection.threads()) {
    if (!isLive(thread) || isArchivedInTree(projection, thread)) continue;
    if (projection.status(thread.id)?.kind !== "needs_you") continue;
    const projectId = projectIdOf(projection, thread);
    if (projectId !== undefined) counts.set(projectId, (counts.get(projectId) ?? 0) + 1);
  }
  return counts;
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

/** FR-I12: the live nodes of feature root `rootId`, HEAD excluded, by derived status. */
export function featureProgress(projection: ThreadProjection, rootId: string): DriverProgress {
  const progress = { done: 0, total: 0, needsYou: 0 };
  for (const thread of projection.threads()) {
    if (thread.doc.rootId !== rootId || thread.id === rootId || !isLive(thread)) continue;
    progress.total += 1;
    const kind = statusOf(projection, thread.id).kind;
    if (kind === "done") progress.done += 1;
    else if (kind === "needs_you") progress.needsYou += 1;
  }
  return progress;
}

/** A driver's row fields (FR-I2, FR-I12); undefined on every other thread. */
function driverView(projection: ThreadProjection, thread: ProjectedThread): DriverView | undefined {
  if (!isDriver(projection, thread.id)) return undefined;
  const { featureRootId, waves = 0, autoWake = true } = thread.doc;
  const root = featureRootId === undefined ? undefined : projection.thread(featureRootId);
  return {
    ...(featureRootId === undefined ? {} : { featureRootId }),
    waves,
    autoWake,
    ...(root === undefined || !isLive(root)
      ? {}
      : { progress: featureProgress(projection, root.id) }),
  };
}

/** A feature root's fields (FR-I6, FR-M3, FR-M4); undefined on every other root. */
function featureRootView(doc: ThreadDoc): FeatureRootView | undefined {
  if (!isFeatureRoot(doc)) return undefined;
  const { featureOf, featureBranch, mergeState = "none", mergeConflictFiles, cleanup } = doc;
  return {
    of: featureOf,
    branch: featureBranch,
    mergeState,
    ...(mergeConflictFiles === undefined ? {} : { conflictFiles: mergeConflictFiles }),
    ...(cleanup === undefined ? {} : { cleanup }),
  };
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
  const projectId = projectIdOf(projection, thread);
  const driver = driverView(projection, thread);
  // FR-I11: the card waits while the driver is active; Done (the confirm's summary turn) clears it.
  const pendingCompletion =
    driver === undefined || doc.lifecycle !== "active" ? undefined : thread.proposedCompletion;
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
    ...(projectId === undefined ? {} : { projectId }),
    ...(driver === undefined ? {} : { driver }),
    ...(pendingCompletion === undefined
      ? {}
      : { pendingCompletion: { summary: pendingCompletion.summary } }),
  };
}

/** `GET /threads` (FR-33): live threads, archived subtrees only on request, newest activity first. */
export function listThreads(
  projection: ThreadProjection,
  { archived = false, ...scope }: ListScope & { archived?: boolean | undefined },
  global: RunSettingsView,
): ChatListItem[] {
  const shortIds = liveShortIds(projection);
  return projection
    .threads()
    .filter(
      (thread) =>
        isLive(thread) &&
        inScope(projection, thread, scope) &&
        (archived || !isArchivedInTree(projection, thread)),
    )
    .toSorted((a, b) => byLastActivity(activityOf(a), activityOf(b)))
    .map((thread) => chatListItem(projection, thread, global, shortIds));
}

function withFeature(doc: ThreadDoc): { feature?: FeatureRootView } {
  const feature = featureRootView(doc);
  return feature === undefined ? {} : { feature };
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
    ...(root.doc.projectId === undefined ? {} : { projectId: root.doc.projectId }),
    ...withFeature(root.doc),
  };
}

/** `GET /roots`: live roots (of `projectId` when set), newest activity first. */
export function listRoots(
  projection: ThreadProjection,
  { projectId }: { projectId?: string | undefined } = {},
): RootSummary[] {
  return projection
    .threads()
    .flatMap((thread) => {
      if (projectId !== undefined && thread.doc.projectId !== projectId) return [];
      const summary = rootSummary(projection, thread.id);
      return summary === undefined ? [] : [summary];
    })
    .toSorted(byLastActivity);
}
