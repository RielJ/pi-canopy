/**
 * Node context NC6: the "mark" input of a future blob-store sweep. A `propose_threads` `attach`
 * stores each file in the blob store and keeps its sha as data on the plan branch and, once the
 * plan launches, on the thread (`attached`). This reads those fields, never a brief.
 */
import type { Plan } from "@pi-canopy/shared/threads/plan";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";

/** An attachment sha as a stored row records it; absent on rows from before NC6 reads as `[]`. */
export function attachedShasOf(row: Pick<ThreadDoc, "attached">): readonly string[] {
  return (row.attached ?? []).map((ref) => ref.sha);
}

/**
 * Every attachment sha that a stored thread or plan references, each once. Deleted and archived
 * threads count (a sweep keeps what anything could still open), and so do plans that have not
 * launched, whose branches carry the refs until they become threads.
 */
export function referencedAttachmentShas(input: {
  readonly threads: readonly { readonly doc: Pick<ThreadDoc, "attached"> }[];
  readonly plans?: readonly Pick<Plan, "branches">[];
}): ReadonlySet<string> {
  const shas = new Set<string>();
  for (const thread of input.threads) {
    for (const sha of attachedShasOf(thread.doc)) shas.add(sha);
  }
  for (const plan of input.plans ?? []) {
    for (const branch of plan.branches) {
      for (const ref of branch.attached ?? []) shas.add(ref.sha);
    }
  }
  return shas;
}
