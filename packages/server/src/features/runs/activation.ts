/**
 * Work a branch (spec W5.1, W5.2): the first send to a DRAFT branch activates it.
 *
 * - `sendBlocker` decides, from the projection, whether a send may go to the thread: an active
 *   thread takes it; a draft takes it and is activated by it, unless it is archived or a dependency
 *   is not Done and the send has no `startAnyway` (W5.2); any other lifecycle is refused. A draft
 *   under an archived ancestor is refused too: nothing in an archived tree starts. Nothing in a
 *   closed tree (`POST /threads/:id/close-tree`) takes a send at all, active threads included.
 * - `activateInTx` flips the row `draft` → `active` in the submitting commit, so the activation and
 *   the input are one atomic write. A retried send with the same `requestId` finds the thread active
 *   and Durable returns the existing submission, so it activates once and runs once.
 * - The brief needs no input of its own: `canopy-context.ts` puts it in the system prompt, ahead of
 *   the first user message.
 */
import type { Tx } from "@earendil-works/pi-durable";
import { isBlockingDependency } from "@/features/threads/lifecycle/derive-status";
import { TREE_ARCHIVED } from "@/features/threads/lifecycle/auto-start";
import type { ProjectedThread, ThreadProjection } from "@/features/threads/views/projection";
import {
  closedTreeMessage,
  closedTreeOf,
  isArchivedInTree,
  waitingTreeMessage,
  waitingTreeOf,
} from "@/features/threads/views/views";
import { ThreadDocs } from "@/features/threads/thread-docs";

export type SendBlocker =
  | { readonly kind: "conflict"; readonly message: string }
  /** W5.2: the draft has dependencies that are not Done; the user may confirm and start anyway. */
  | { readonly kind: "waiting_on_sibling"; readonly message: string };

/** Ids of `thread`'s dependencies that are not Done (FR-12 note, FR-13). */
export function openDependencies(projection: ThreadProjection, thread: ProjectedThread): string[] {
  return thread.doc.dependsOn.filter((id) => isBlockingDependency(projection.thread(id)?.doc));
}

/** Why nothing may run in `thread` (it is in a closed tree), or null. */
export function closedBlocker(
  projection: Pick<ThreadProjection, "thread" | "threads">,
  thread: ProjectedThread,
): { readonly kind: "conflict"; readonly message: string } | null {
  const closed = closedTreeOf(projection, thread);
  return closed === undefined ? null : { kind: "conflict", message: closedTreeMessage(closed) };
}

/** Why a send cannot go to `thread` now, or null when it can (and activates a draft). */
export function sendBlocker(
  projection: ThreadProjection,
  thread: ProjectedThread,
  startAnyway: boolean,
): SendBlocker | null {
  const closed = closedBlocker(projection, thread);
  if (closed !== null) return closed;
  const { lifecycle } = thread.doc;
  if (lifecycle === "active") return null;
  if (lifecycle !== "draft") return { kind: "conflict", message: `The thread is ${lifecycle}` };
  if (thread.doc.archived) return { kind: "conflict", message: "The thread is archived" };
  if (isArchivedInTree(projection, thread)) return { kind: "conflict", message: TREE_ARCHIVED };
  // Multi-tree Grow FR-W4: the tree branches from base once the trees it waits for merge.
  const waiting = waitingTreeOf(projection, thread);
  if (waiting !== undefined && !startAnyway) {
    return { kind: "waiting_on_sibling", message: waitingTreeMessage(projection, waiting) };
  }
  const open = openDependencies(projection, thread).length;
  if (open > 0 && !startAnyway) {
    const noun = open === 1 ? "dependency isn't" : "dependencies aren't";
    return { kind: "waiting_on_sibling", message: `${open} ${noun} Done` };
  }
  return null;
}

/** Activate `thread` in this commit when it is still a draft (W5.1). */
export async function activateInTx(tx: Tx, thread: ProjectedThread): Promise<void> {
  if (thread.doc.lifecycle !== "draft") return;
  const row = await tx.doc(ThreadDocs, thread.id, thread.doc);
  if (row.lifecycle === "draft") row.lifecycle = "active";
}
