import type { CloseTreeResponse } from "@pi-canopy/shared/tree/tree-requests";
import type { ThreadFacts } from "@/features/chat/header/thread-facts";
import type { ClosedTreeView } from "@pi-canopy/shared/threads/thread-summary";
import type { TreeSummary } from "@pi-canopy/shared/tree/tree";
import type { CloseOutcome } from "@pi-canopy/shared/threads/thread-fields";

/**
 * Which tree Close and Reopen act on (`POST /threads/:id/close-tree`, `/reopen-tree`). A feature
 * (a feature root) or a plain root chat, from its HEAD.
 */
export type TreeKind = "feature" | "chat";

/** What the Close dialog and Reopen name and send. */
export type TreeTarget = {
  /** The id in the request path: the root HEAD. */
  readonly threadId: string;
  /** The tree's title. */
  readonly title: string;
  readonly kind: TreeKind;
};

/** The fields of a thread that decide whether it can close or reopen its tree. */
export type TreeActionThread = Pick<ThreadFacts, "id" | "rootId" | "title" | "closed">;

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
 * The tree `thread` can close, or null: a root HEAD closes its own tree, a feature when the root
 * has one. Nothing on any other node, on a closed tree, or while `roots` (`GET /roots`, which names
 * the feature roots) is loading or does not list the root.
 */
export function closeTreeTarget(
  thread: TreeActionThread,
  roots: readonly TreeSummary[] | undefined,
): TreeTarget | null {
  if (thread.closed !== undefined || roots === undefined) return null;
  if (thread.id !== thread.rootId) return null;
  const root = roots.find((candidate) => candidate.id === thread.id);
  if (root === undefined) return null;
  return {
    threadId: thread.id,
    title: thread.title,
    kind: root.feature === undefined ? "chat" : "feature",
  };
}

/**
 * The closed tree's kind: a feature when its root has one. `roots` may still be loading; a root it
 * does not list reads as a chat tree.
 */
export function closedTreeKind(
  closed: ClosedTreeView,
  roots: readonly TreeSummary[] | undefined,
): TreeKind {
  return roots?.find((root) => root.id === closed.rootId)?.feature === undefined
    ? "chat"
    : "feature";
}

/**
 * The tree `thread` can reopen from its ⋯ menu, or null: the closed root HEAD. Other nodes of a
 * closed tree reopen from the composer's banner.
 */
export function reopenTreeTarget(
  thread: TreeActionThread,
  roots: readonly TreeSummary[] | undefined,
): TreeTarget | null {
  const closed = thread.closed;
  if (closed === undefined || thread.id !== closed.rootId) return null;
  const title = roots?.find((root) => root.id === closed.rootId)?.title ?? thread.title;
  return { threadId: thread.id, title, kind: closedTreeKind(closed, roots) };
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
