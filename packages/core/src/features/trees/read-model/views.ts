/**
 * Pure builders from tree and thread records (plus the harness's activity) to the contract's views
 * (§5 read model). They read capability flags through `TreeHarness`, never the harness id (AR-2).
 */
import type { TreeHarness } from "@pi-canopy/shared/harness";
import type { TreeNode, TreeSummary } from "@pi-canopy/shared/tree/tree";
import type { ChatRow } from "@pi-canopy/shared/threads/chat-list";
import type { ThreadStatus } from "@pi-canopy/shared/threads/thread-fields";
import type { ThreadHeader } from "@pi-canopy/shared/threads/thread-header";
import type { ClosedTreeView, ThreadSummary } from "@pi-canopy/shared/threads/thread-summary";
import type { SessionActivity } from "@/features/harness/port/harness";
import type { ThreadRecord, TreeRecord } from "../records/thread-records";

const SHORT_SHA_LENGTH = 7;

/**
 * A thread's status from its record and its session's activity. Built here: `archived`, `dropped`,
 * `done` (records), `discussing` / `building` (a running or background session, by mode), else
 * `idle`. The other kinds in `THREAD_STATUS_PRECEDENCE` (queued, waiting, needs_you, merged,
 * failed, …) are added by the features that own them, each in its precedence slot.
 */
export function threadStatus(args: {
  readonly thread: ThreadRecord;
  readonly activity: SessionActivity;
}): ThreadStatus {
  const { thread, activity } = args;
  if (thread.archived) return { kind: "archived" };
  if (thread.lifecycle === "dropped") return { kind: "dropped" };
  if (thread.lifecycle === "completed") return { kind: "done" };
  switch (activity.kind) {
    case "running":
    case "background":
      return thread.mode === "build" ? { kind: "building" } : { kind: "discussing" };
    case "idle":
      return { kind: "idle" };
    default: {
      const _exhaustive: never = activity;
      return _exhaustive;
    }
  }
}

export function threadSummary(args: {
  readonly thread: ThreadRecord;
  readonly shortId: string;
  readonly status: ThreadStatus;
}): ThreadSummary {
  const { thread, shortId, status } = args;
  return {
    id: thread.id,
    shortId,
    rootId: thread.treeId,
    parentId: thread.parentId,
    kind: thread.kind,
    title: thread.title,
    mode: thread.mode,
    lifecycle: thread.lifecycle,
    status,
    archived: thread.archived,
    lastActivityAt: thread.lastActivityAt,
    tags: [...thread.tags],
  };
}

export function closedTreeView(tree: TreeRecord): ClosedTreeView | undefined {
  if (tree.closed === null) return undefined;
  return {
    rootId: tree.id,
    outcome: tree.closed.outcome,
    reason: tree.closed.reason,
    at: tree.closed.at,
  };
}

function withClosed(tree: TreeRecord): { closed?: ClosedTreeView } {
  const closed = closedTreeView(tree);
  return closed === undefined ? {} : { closed };
}

function baseShortSha(tree: TreeRecord): { baseShortSha?: string } {
  const sha = tree.repo.baseSha.slice(0, SHORT_SHA_LENGTH);
  return sha === "" ? {} : { baseShortSha: sha };
}

export function treeSummary(args: {
  readonly tree: TreeRecord;
  readonly harness: TreeHarness;
  /** The tree's threads, archived ones included. */
  readonly threads: readonly ThreadRecord[];
}): TreeSummary {
  const { tree, harness, threads } = args;
  const lastActivityAt = threads.reduce(
    (latest, thread) => Math.max(latest, thread.lastActivityAt),
    tree.createdAt,
  );
  return {
    id: tree.id,
    title: tree.title,
    ...(tree.projectId === null ? {} : { projectId: tree.projectId }),
    tree: harness,
    repo: { ...tree.repo },
    ...baseShortSha(tree),
    createdAt: tree.createdAt,
    lastActivityAt,
    threadCount: threads.length,
    ...withClosed(tree),
  };
}

export function chatRow(args: {
  readonly summary: ThreadSummary;
  readonly thread: ThreadRecord;
  readonly tree: TreeRecord;
}): ChatRow {
  const { summary, thread, tree } = args;
  return {
    ...summary,
    harness: tree.harness,
    messageCount: thread.messageCount,
    ...withClosed(tree),
  };
}

/** Not built yet: `suggestedTags` (C5), `pulledFrom`, `archivedAncestor`, gate, chain, grow. */
export function threadHeader(args: {
  readonly summary: ThreadSummary;
  readonly thread: ThreadRecord;
  readonly tree: TreeRecord;
  readonly harness: TreeHarness;
}): ThreadHeader {
  const { summary, thread, tree, harness } = args;
  return {
    ...summary,
    tree: harness,
    ...baseShortSha(tree),
    ...(thread.brief === null ? {} : { brief: thread.brief }),
    suggestedTags: [],
    pulledFrom: [],
    dependsOn: [...thread.dependsOn],
    ...withClosed(tree),
  };
}

function nodeLabel(thread: ThreadRecord): TreeNode["label"] {
  if (thread.kind === "head") return "HEAD";
  if (thread.lifecycle === "draft") return "DRAFT";
  return "THREAD";
}

/** Not built yet: fork groups, goal, chain, gate, asks, approvals and background badges. */
export function treeNode(args: {
  readonly summary: ThreadSummary;
  readonly thread: ThreadRecord;
  readonly tree: TreeRecord;
  /** The tree's threads, to count the ones this node unblocks. */
  readonly threads: readonly ThreadRecord[];
}): TreeNode {
  const { summary, thread, tree, threads } = args;
  return {
    ...summary,
    label: nodeLabel(thread),
    forkGroupId: null,
    archivedInTree: thread.archived,
    ...withClosed(tree),
    modelShortName: thread.runSettings.model?.id ?? null,
    unblocks: threads.filter((other) => other.dependsOn.includes(thread.id)).length,
  };
}
