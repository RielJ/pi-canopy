import type {
  GraphNode,
  ArchivedAncestor,
  ChatListItem,
  ClosedTreeView,
  DriverProgress,
  DriverTree,
  DriverView,
  FeatureRootView,
  FeatureStatus,
  RootSummary,
} from "@pi-canopy/shared/api/views";
import { landsNothing } from "@pi-canopy/shared/threads/fork-group";
import type { ThreadDoc, TreeClosed } from "@pi-canopy/shared/threads/thread-doc";
import { isHeadLed } from "@pi-canopy/shared/threads/thread-role";
import {
  threadAutoStart,
  threadSuggestedTags,
  threadTags,
} from "@pi-canopy/shared/threads/thread-fields";
import type { ThreadStatus } from "@pi-canopy/shared/threads/thread-status";
import { withCompletion } from "./completion-view";
import type { ProjectedThread, ThreadProjection } from "./projection";
import { liveShortIds, shortIdOf } from "./short-ids";
import { effectiveSettings, type RunSettingsDefaults } from "../run-settings";
import { isDriver } from "@/features/improve/start";
import { blockersOf, driverTreesOf } from "@/features/feature-roots/driver-trees";
import { featureBaseOf } from "@/features/feature-roots/feature-base";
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

/** A closed tree's root HEAD and its `closed` record (`POST /threads/:id/close-tree`). */
export type ClosedTree = { readonly root: ProjectedThread; readonly closed: TreeClosed };

/**
 * The closed tree `thread` is in, or undefined. A tree is a root HEAD and its subtree; a feature's
 * tree also holds its driver (the feature root's `featureOf`) and the driver's subtree. Walks up
 * from `thread`: the first ancestor that is a closed HEAD, or a driver whose feature root is
 * closed, names the tree.
 */
export function closedTreeOf(
  projection: Pick<ThreadProjection, "thread" | "threads">,
  thread: ProjectedThread,
): ClosedTree | undefined {
  const seen = new Set<string>();
  let current: ProjectedThread | undefined = thread;
  while (current !== undefined && !seen.has(current.id)) {
    seen.add(current.id);
    const doc: ThreadDoc = current.doc;
    if (doc.kind === "head" && doc.closed !== undefined) {
      return { root: current, closed: doc.closed };
    }
    if (doc.featureRootId !== undefined) {
      const closed = closedDriverOf(projection, current);
      if (closed !== undefined) return closed;
    }
    const parentId: string | null = doc.parentId;
    current = parentId === null ? undefined : projection.thread(parentId);
  }
  return undefined;
}

/**
 * Multi-tree Grow §3.6: a driver is closed only when every tree it launched is closed. Reports the
 * most recently closed one.
 */
function closedDriverOf(
  projection: Pick<ThreadProjection, "thread" | "threads">,
  driver: ProjectedThread,
): ClosedTree | undefined {
  // The first tree is open in the common case: answer without walking every thread.
  const first = projection.thread(driver.doc.featureRootId ?? "");
  if (first !== undefined && first.doc.deletedAt === undefined && first.doc.closed === undefined) {
    return undefined;
  }
  const trees = driverTreesOf(projection, driver.id);
  let last: ClosedTree | undefined;
  for (const root of trees) {
    const closed = root.doc.closed;
    if (closed === undefined) return undefined;
    if (last === undefined || closed.at >= last.closed.at) last = { root, closed };
  }
  return last;
}

/**
 * Multi-tree Grow FR-W4: the root of `thread`'s tree when that tree waits for other trees to
 * merge (`waitsOn` not empty), else undefined. Nothing in it starts or wakes on its own; the user
 * can still talk to its HEAD.
 */
export function waitingTreeOf(
  projection: Pick<ThreadProjection, "thread">,
  thread: Pick<ProjectedThread, "doc">,
): ProjectedThread | undefined {
  const root = projection.thread(thread.doc.rootId);
  const waitsOn = root?.doc.waitsOn;
  return waitsOn === undefined || waitsOn.length === 0 ? undefined : root;
}

/** Why a node of a waiting tree does not start: names the trees it waits for. */
export function waitingTreeMessage(
  projection: Pick<ThreadProjection, "thread">,
  root: ProjectedThread,
): string {
  const titles = (root.doc.waitsOn ?? []).map(
    (id) => `"${projection.thread(id)?.doc.title ?? id}"`,
  );
  return `The tree "${root.doc.title}" waits for ${titles.join(", ")} to merge.`;
}

/** Why nothing in a closed tree runs, starts, wakes or takes a message: names the tree. */
export function closedTreeMessage({ root }: ClosedTree): string {
  const noun = isFeatureRoot(root.doc) ? "feature" : "tree";
  return `The ${noun} "${root.doc.title}" is closed. Reopen it first.`;
}

/** A row's `closed`: present only on rows in a closed tree. */
export function closedViewOf(
  projection: Pick<ThreadProjection, "thread" | "threads">,
  thread: ProjectedThread,
): { closed?: ClosedTreeView } {
  const tree = closedTreeOf(projection, thread);
  if (tree === undefined) return {};
  const { outcome, reason, at } = tree.closed;
  return { closed: { rootId: tree.root.id, outcome, reason, at } };
}

/** The nearest archived thread strictly above `thread`, as a row's `archivedAncestor` (spec §3). */
export function archivedAncestorOf(
  projection: ThreadProjection,
  thread: ProjectedThread,
): { archivedAncestor?: ArchivedAncestor } {
  const seen = new Set<string>([thread.id]);
  let parentId = thread.doc.parentId;
  while (parentId !== null && !seen.has(parentId)) {
    const parent = projection.thread(parentId);
    if (parent === undefined) return {};
    if (parent.doc.archived) {
      return { archivedAncestor: { id: parent.id, title: parent.doc.title } };
    }
    seen.add(parentId);
    parentId = parent.doc.parentId;
  }
  return {};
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

export function statusOf(projection: Pick<ThreadProjection, "status">, id: string): ThreadStatus {
  const status = projection.status(id);
  if (status === undefined) throw new Error(`thread ${id} left the projection`);
  return status;
}

/**
 * FR-I12: for every root, its live nodes (HEAD excluded) by derived status. One pass over the
 * projection, so a list with many drivers stays O(threads) (F41).
 */
type FeatureIndex = {
  readonly byRoot: Map<string, Tally>;
  /** Multi-tree Grow FR-V1: each driver's live trees, oldest first, as `driverTreesOf` lists them. */
  readonly treesByDriver: Map<string, ProjectedThread[]>;
};

function featureIndex(projection: ThreadProjection): FeatureIndex {
  const byRoot = new Map<string, Tally>();
  const treesByDriver = new Map<string, ProjectedThread[]>();
  for (const thread of projection.threads()) {
    const { rootId, featureOf } = thread.doc;
    if (thread.id === rootId) {
      if (thread.doc.kind === "head" && featureOf !== undefined && isLive(thread)) {
        const trees = treesByDriver.get(featureOf) ?? [];
        trees.push(thread);
        treesByDriver.set(featureOf, trees);
      }
      continue;
    }
    if (!isLive(thread)) continue;
    let tally = byRoot.get(rootId);
    if (tally === undefined) {
      tally = emptyTally();
      byRoot.set(rootId, tally);
    }
    countNode(tally, thread, statusOf(projection, thread.id).kind);
  }
  for (const trees of treesByDriver.values()) {
    trees.sort((a, b) => a.doc.createdAt - b.doc.createdAt || a.id.localeCompare(b.id));
  }
  return { byRoot, treesByDriver };
}

/**
 * Lookups that cost O(threads) to build. Build one per list and share it across the rows; a
 * single row builds its own.
 */
export type RowIndex = {
  readonly shortIds: ReadonlyMap<string, string>;
  /** A feature root's progress; the per-root index is built on the first call. */
  readonly progressOf: (rootId: string) => DriverProgress;
  /** A driver's live trees, oldest first; shares the progress index's walk. */
  readonly treesOf: (driverId: string) => readonly ProjectedThread[];
};

/**
 * FR-I12: one feature root's live nodes (HEAD excluded) by derived status. Merge into base reads it
 * (`featureMergeBlocker`); a list of rows shares `rowIndex` instead.
 */
export function featureProgress(
  projection: Pick<ThreadProjection, "threads" | "status">,
  rootId: string,
): DriverProgress {
  return progressOfMembers(projection, rootId, liveMembersOf(projection, rootId));
}

/** `featureProgress` over a root's live members, already collected (the HEAD may be among them). */
function progressOfMembers(
  projection: Pick<ThreadProjection, "status">,
  rootId: string,
  members: readonly ProjectedThread[],
): DriverProgress {
  const tally = emptyTally();
  for (const thread of members) {
    if (thread.id === rootId) continue;
    countNode(tally, thread, statusOf(projection, thread.id).kind);
  }
  return progressOf(tally);
}

/** Live threads whose tree is `rootId`, the HEAD included. */
function liveMembersOf(
  projection: Pick<ThreadProjection, "threads">,
  rootId: string,
): ProjectedThread[] {
  return projection.threads().filter((thread) => isLive(thread) && thread.doc.rootId === rootId);
}

/** A feature's progress while it is counted; `progressOf` turns it into the wire shape. */
type Tally = { done: number; total: number; needsYou: number; dropped: number };

function emptyTally(): Tally {
  return { done: 0, total: 0, needsYou: 0, dropped: 0 };
}

/**
 * Adds one live node to a feature's progress. A dropped node lands nothing (`landsNothing`, the
 * rule the HEAD's tree-done check settles on too), so it counts toward neither `total` nor `done`:
 * otherwise one dropped node holds the feature at 28/29 and blocks merge forever.
 */
function countNode(tally: Tally, thread: ProjectedThread, kind: ThreadStatus["kind"]): void {
  if (landsNothing(thread.doc.lifecycle)) {
    tally.dropped += 1;
    return;
  }
  tally.total += 1;
  if (kind === "done") tally.done += 1;
  else if (kind === "needs_you") tally.needsYou += 1;
}

function progressOf({ dropped, ...counts }: Tally): DriverProgress {
  return dropped > 0 ? { ...counts, dropped } : counts;
}

export function rowIndex(projection: ThreadProjection): RowIndex {
  let built: FeatureIndex | undefined;
  return {
    shortIds: liveShortIds(projection),
    progressOf: (rootId) => {
      built ??= featureIndex(projection);
      return progressOf(built.byRoot.get(rootId) ?? emptyTally());
    },
    treesOf: (driverId) => {
      built ??= featureIndex(projection);
      return built.treesByDriver.get(driverId) ?? [];
    },
  };
}

/** A driver's row fields (FR-I2, FR-I12); undefined on every other thread. */
function driverView(
  projection: ThreadProjection,
  thread: ProjectedThread,
  index: RowIndex,
): DriverView | undefined {
  if (!isDriver(projection, thread.id)) return undefined;
  const { featureRootId, waves = 0, autoWake = true } = thread.doc;
  const root = featureRootId === undefined ? undefined : projection.thread(featureRootId);
  const trees = index
    .treesOf(thread.id)
    .map((tree) => driverTree(projection, tree, index.progressOf(tree.id)));
  const listed = trees.length === 0 ? {} : { trees };
  if (root === undefined || !isLive(root)) {
    return {
      ...(featureRootId === undefined ? {} : { featureRootId }),
      waves,
      autoWake,
      ...listed,
    };
  }
  const progress = index.progressOf(root.id);
  const status = isHeadLed(root.doc) ? featureStatus(projection, root, progress) : undefined;
  return {
    featureRootId: root.id,
    waves,
    autoWake,
    progress,
    ...(status === undefined ? {} : { featureStatus: status }),
    ...listed,
  };
}

/** Why a tree has not started (`GraphNode.waitsFor`), or undefined once released. */
export type TreeWait = NonNullable<GraphNode["waitsFor"]>;

/**
 * Multi-tree Grow FR-V1, FR-V3: a root HEAD's wait state. Blocked names the blockers closed
 * without merging; waiting names the unmerged ones. Undefined when it waits for nothing or every
 * blocker merged.
 */
export function treeWaitOf(
  projection: Pick<ThreadProjection, "thread">,
  root: ProjectedThread,
): TreeWait | undefined {
  const ids = root.doc.waitsOn ?? [];
  if (ids.length === 0) return undefined;
  const blockers = blockersOf(projection, ids);
  if (blockers.kind === "blocked") return { status: "blocked", trees: blockers.gone };
  if (blockers.kind === "merged") return undefined;
  const trees = ids.flatMap((rootId) => {
    const tree = projection.thread(rootId);
    return tree === undefined || tree.doc.mergeState === "merged"
      ? []
      : [{ rootId, title: tree.doc.title }];
  });
  return trees.length === 0 ? undefined : { status: "waiting", trees };
}

/** Multi-tree Grow FR-V1: one of a driver's trees, with its wait state. */
function driverTree(
  projection: ThreadProjection,
  root: ProjectedThread,
  progress: DriverProgress,
): DriverTree {
  const wait = treeWaitOf(projection, root);
  const waitsOn = wait?.trees ?? [];
  const status: FeatureStatus = wait?.status ?? featureStatus(projection, root, progress);
  return { rootId: root.id, title: root.doc.title, status, progress, waitsOn };
}

/** Thread-structure FR-D1: a HEAD-led feature's state for its Improve list item. */
function featureStatus(
  projection: ThreadProjection,
  root: ProjectedThread,
  progress: DriverProgress,
): FeatureStatus {
  if (root.doc.mergeState === "merged") return "merged";
  if (root.doc.featureDone !== undefined) return "done";
  const needsYou = projection.status(root.id)?.kind === "needs_you" || progress.needsYou > 0;
  return needsYou ? "needs_you" : "running";
}

/** A feature root's fields (FR-I6, FR-M3, FR-M4); undefined on every other root. */
function featureRootView(
  doc: ThreadDoc,
  progress: DriverProgress,
  base: string | undefined,
): FeatureRootView | undefined {
  if (!isFeatureRoot(doc)) return undefined;
  const { featureOf, featureBranch, mergeState = "none", mergeConflictFiles, cleanup } = doc;
  return {
    of: featureOf,
    branch: featureBranch,
    ...(base === undefined ? {} : { base }),
    mergeState,
    ...(mergeConflictFiles === undefined ? {} : { conflictFiles: mergeConflictFiles }),
    ...(cleanup === undefined ? {} : { cleanup }),
    ...(isHeadLed(doc) ? { lead: "head" as const } : {}),
    ...(doc.featureDone === undefined ? {} : { doneSummary: doc.featureDone.summary }),
    ...(doc.treeHealth === undefined ? {} : { health: doc.treeHealth }),
    ...(doc.budget === undefined ? {} : { budget: doc.budget }),
    progress,
  };
}

/**
 * `defaults` is the level under a root's run settings, per project (W10.3, F49); the row shows the
 * effective values.
 * `index` is `rowIndex(projection)`; pass one when building many rows.
 */
export function chatListItem(
  projection: ThreadProjection,
  thread: ProjectedThread,
  defaults: RunSettingsDefaults,
  index: RowIndex = rowIndex(projection),
): ChatListItem {
  const { doc } = thread;
  const { queuedMessage } = projection.runtime(thread.id);
  const projectId = projectIdOf(projection, thread);
  const driver = driverView(projection, thread, index);
  // FR-I11: the card waits while the driver is active; Done (the confirm's summary turn) clears it.
  const pendingCompletion =
    driver === undefined || doc.lifecycle !== "active" ? undefined : thread.proposedCompletion;
  return {
    id: thread.id,
    shortId: shortIdOf(index.shortIds, thread.id),
    rootId: doc.rootId,
    parentId: doc.parentId,
    kind: doc.kind,
    title: doc.title,
    mode: doc.mode,
    lifecycle: doc.lifecycle,
    archived: doc.archived,
    ...archivedAncestorOf(projection, thread),
    ...closedViewOf(projection, thread),
    messageCount: thread.messageCount,
    status: statusOf(projection, thread.id),
    ...withCompletion(projection.runtime(thread.id)),
    ...(doc.brief === null ? {} : { brief: doc.brief }),
    ...(queuedMessage === null ? {} : { queuedMessage }),
    dependsOn: doc.dependsOn,
    pulledFrom: doc.pulledFrom ?? [],
    settings: effectiveSettings(projection, thread, defaults),
    tags: [...threadTags(doc)],
    suggestedTags: [...threadSuggestedTags(doc)],
    autoStart: threadAutoStart(doc),
    lastActivityAt: thread.lastActivityAt,
    ...(projectId === undefined ? {} : { projectId }),
    ...(doc.taskId === undefined ? {} : { taskId: doc.taskId }),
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
  defaults: RunSettingsDefaults,
): ChatListItem[] {
  const index = rowIndex(projection);
  return projection
    .threads()
    .filter(
      (thread) =>
        isLive(thread) &&
        inScope(projection, thread, scope) &&
        (archived || !isArchivedInTree(projection, thread)),
    )
    .toSorted((a, b) => byLastActivity(activityOf(a), activityOf(b)))
    .map((thread) => chatListItem(projection, thread, defaults, index));
}

function withFeature(
  projection: ThreadProjection,
  root: ProjectedThread,
  members: readonly ProjectedThread[],
): { feature?: FeatureRootView } {
  if (!isFeatureRoot(root.doc)) return {};
  const base = featureBaseOf(root.doc, (id) => projection.thread(id)?.doc);
  const progress = progressOfMembers(projection, root.id, members);
  const feature = featureRootView(root.doc, progress, base);
  return feature === undefined ? {} : { feature };
}

/** One root with its summary counts. Undefined when `rootId` is not a live HEAD. */
export function rootSummary(projection: ThreadProjection, rootId: string): RootSummary | undefined {
  const root = projection.thread(rootId);
  if (root === undefined) return undefined;
  return summarize(projection, root, () => liveMembersOf(projection, rootId));
}

/**
 * `rootSummary` for `root`. `membersOf` returns its live members; `listRoots` passes them
 * pre-grouped so a list of N roots walks the threads once, not N times (or 2N for features).
 */
function summarize(
  projection: ThreadProjection,
  root: ProjectedThread,
  membersOf: () => readonly ProjectedThread[],
): RootSummary | undefined {
  if (!isLive(root) || root.doc.kind !== "head") return undefined;
  const repo = root.doc.repo;
  if (repo === undefined) return undefined;
  const members = membersOf();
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
    ...withFeature(projection, root, members),
    ...(root.doc.archived === true ? { archived: true } : {}),
    ...closedViewOf(projection, root),
  };
}

/** `GET /roots`: live roots (of `projectId` when set), newest activity first. */
export function listRoots(
  projection: ThreadProjection,
  { projectId }: { projectId?: string | undefined } = {},
): RootSummary[] {
  const all = projection.threads();
  const membersByRoot = new Map<string, ProjectedThread[]>();
  for (const thread of all) {
    if (!isLive(thread)) continue;
    const members = membersByRoot.get(thread.doc.rootId);
    if (members === undefined) membersByRoot.set(thread.doc.rootId, [thread]);
    else members.push(thread);
  }
  return all
    .flatMap((thread) => {
      if (projectId !== undefined && thread.doc.projectId !== projectId) return [];
      const summary = summarize(projection, thread, () => membersByRoot.get(thread.id) ?? []);
      return summary === undefined ? [] : [summary];
    })
    .toSorted(byLastActivity);
}
