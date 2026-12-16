import type { CloseTreeResponse } from "@pi-canopy/shared/contract/tree/tree-requests";
import type { ThreadFacts } from "@/features/chat/header/thread-facts";
import type { ClosedTreeView } from "@pi-canopy/shared/contract/threads/thread-summary";
import type { TreeSummary } from "@pi-canopy/shared/contract/tree/tree";
import type { CloseOutcome } from "@pi-canopy/shared/contract/threads/thread-fields";

/**
 * Which tree Close and Reopen act on (`POST /threads/:id/close-tree`, `/reopen-tree`). A feature
 * (a feature root, from its HEAD or its driver) or a plain root chat; never the Improve root.
 */
export type TreeKind = "feature" | "chat";

/** What the Close dialog and Reopen name and send. */
export type TreeTarget = {
  /** The id in the request path: the root HEAD, or the feature's driver. */
  readonly threadId: string;
  /** The tree's title: the root's, or the driver's before its root lists. */
  readonly title: string;
  readonly kind: TreeKind;
};

/** The fields of a thread that decide whether it can close or reopen its tree. */
export type TreeActionThread = Pick<ThreadFacts, "id" | "rootId" | "title" | "closed"> &
  Partial<Pick<ThreadFacts, "driver">>;

export const OUTCOME_LABEL = {
  done: "Done",
  abandoned: "Abandoned",
} as const satisfies Record<CloseOutcome, string>;

/** "Close feature…" or "Close chat tree…". */
export function closeTreeLabel(kind: TreeKind): string {
  return kind === "feature" ? "Close feature…" : "Close chat tree…";
}

/** "Feature closed" or "Chat tree closed". */
export function closedTreeLabel(kind: TreeKind): string {
  return kind === "feature" ? "Feature closed" : "Chat tree closed";
}

/**
 * The tree `thread` can close, or null: a launched driver closes its feature root; a root HEAD
 * closes its own tree, a feature when the root has one. Nothing on any other node, on a closed
 * tree, on the Improve root, or while `roots` (`GET /roots`, which names the Improve root and the
 * feature roots) is loading or does not list the root.
 */
export function closeTreeTarget(
  thread: TreeActionThread,
  roots: readonly TreeSummary[] | undefined,
): TreeTarget | null {
  if (thread.closed !== undefined || roots === undefined) return null;
  const featureRootId = thread.driver?.featureRootId;
  // Multi-tree Grow §3.6: Close on a driver names its first tree only, so a driver with several
  // trees offers none; each tree closes from its own HEAD.
  if (hasSeveralTrees(thread)) return null;
  if (featureRootId !== undefined) {
    const featureRoot = roots.find((root) => root.id === featureRootId);
    return { threadId: thread.id, title: featureRoot?.title ?? thread.title, kind: "feature" };
  }
  if (thread.id !== thread.rootId) return null;
  const root = roots.find((candidate) => candidate.id === thread.id);
  if (root === undefined || root.system === "improve") return null;
  return {
    threadId: thread.id,
    title: thread.title,
    kind: root.feature === undefined ? "chat" : "feature",
  };
}

/** Multi-tree Grow FR-V1: the driver launched more than one tree. */
function hasSeveralTrees(thread: Pick<ThreadFacts, "driver">): boolean {
  return (thread.driver?.trees?.length ?? 0) > 1;
}

/**
 * The closed tree's kind: a feature when its root has one or `thread` is the driver. `roots` may
 * still be loading; a root it does not list reads as a chat tree.
 */
export function closedTreeKind(
  closed: ClosedTreeView,
  thread: Pick<ThreadFacts, "driver"> | undefined,
  roots: readonly TreeSummary[] | undefined,
): TreeKind {
  if (thread?.driver?.featureRootId === closed.rootId) return "feature";
  if (thread?.driver?.trees?.some((tree) => tree.rootId === closed.rootId) === true) {
    return "feature";
  }
  return roots?.find((root) => root.id === closed.rootId)?.feature === undefined
    ? "chat"
    : "feature";
}

/**
 * The tree `thread` can reopen from its ⋯ menu, or null: the closed root HEAD, or the closed
 * feature's driver. Other nodes of a closed tree reopen from the composer's banner.
 */
export function reopenTreeTarget(
  thread: TreeActionThread,
  roots: readonly TreeSummary[] | undefined,
): TreeTarget | null {
  const closed = thread.closed;
  if (closed === undefined) return null;
  if (thread.id !== closed.rootId) {
    if (thread.driver?.featureRootId !== closed.rootId || hasSeveralTrees(thread)) return null;
  }
  const title = roots?.find((root) => root.id === closed.rootId)?.title ?? thread.title;
  return { threadId: thread.id, title, kind: closedTreeKind(closed, thread, roots) };
}

/** The success toast's second line: what Close saved and what it could not remove. */
export function closeTreeSummary(
  result: Pick<CloseTreeResponse, "wipCommits" | "worktreeFailures">,
): string {
  const wip = result.wipCommits.length;
  const saved =
    wip === 0
      ? "No uncommitted work to save."
      : `${wip} WIP ${wip === 1 ? "commit" : "commits"} saved uncommitted work.`;
  const failures = result.worktreeFailures.length;
  if (failures === 0) return saved;
  return `${saved} ${failures} ${failures === 1 ? "worktree" : "worktrees"} could not be removed.`;
}
