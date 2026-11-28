/**
 * Tree workflow U6: chain agents. A strict linear chain of Build nodes in a feature tree (stamped
 * at launch as `ThreadDoc.chain`) shares one worktree and one branch: the first node's.
 *
 * - Node `index` builds only after every node before it in the chain is Done, and never while
 *   another node of the chain has a run going, since they share a working tree.
 * - A later node takes the first node's worktree and branch instead of making its own.
 * - The worktree stays until every node in the chain is finished, so the next node needs no new
 *   checkout or dependency install.
 *
 * Each node keeps its own conversation, so its chat is its slice of the chain's work; the notes of
 * the node before it reach it through its brief (C3).
 */
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import { isRetired } from "@/features/threads/lifecycle/derive-status";
import type { ProjectedThread, ThreadProjection } from "@/features/threads/views/projection";

type ChainProjection = Pick<ThreadProjection, "thread" | "threads">;

/** The live nodes of `thread`'s chain, first node first. Empty when it is not in a chain. */
export function chainMembers(
  projection: ChainProjection,
  thread: Pick<ProjectedThread, "doc">,
): ProjectedThread[] {
  const chain = thread.doc.chain;
  if (chain === undefined) return [];
  return projection
    .threads()
    .filter((each) => each.doc.chain?.firstId === chain.firstId && !isRetired(each.doc))
    .toSorted((a, b) => (a.doc.chain?.index ?? 0) - (b.doc.chain?.index ?? 0));
}

/**
 * Why `threadId`'s build must wait for its chain, or undefined when it may start: a node before it
 * is not Done, or another node of the chain has a run going.
 */
export function chainHold(
  projection: ChainProjection,
  threadId: string,
  isRunActive: (threadId: string) => boolean,
): string | undefined {
  const thread = projection.thread(threadId);
  const index = thread?.doc.chain?.index;
  if (thread === undefined || index === undefined) return undefined;
  for (const member of chainMembers(projection, thread)) {
    if (member.id === threadId) continue;
    if (isRunActive(member.id)) return `"${member.doc.title}" is working in the chain's worktree`;
    const before = (member.doc.chain?.index ?? 0) < index;
    if (before && member.doc.lifecycle !== "completed") {
      return `"${member.doc.title}" comes first in the chain`;
    }
  }
  return undefined;
}

/** The chain's worktree and branch for a later node: the first node's, once it has one. */
export function chainLocation(
  projection: ChainProjection,
  doc: Pick<ThreadDoc, "chain">,
): { readonly path: string; readonly branch: string } | undefined {
  if (doc.chain === undefined || doc.chain.index === 0) return undefined;
  const build = projection.thread(doc.chain.firstId)?.doc.build;
  return build === undefined ? undefined : { path: build.worktree, branch: build.branch };
}

/** True while another live node of `thread`'s chain is not finished: the worktree must stay. */
export function chainKeepsWorktree(
  projection: ChainProjection,
  thread: Pick<ProjectedThread, "id" | "doc">,
): boolean {
  return chainMembers(projection, thread).some(
    (member) => member.id !== thread.id && member.doc.lifecycle !== "completed",
  );
}
