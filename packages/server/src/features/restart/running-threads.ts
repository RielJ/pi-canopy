/**
 * The threads a restart pauses (W7.2: "N runs will pause and resume"): every live thread with an
 * active run, from the runs feature's tracker and the threads projection.
 */
import type { LiveThreadRef } from "@pi-canopy/shared/projects/project";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";

/** A thread as the projection holds it, cut to what a ref needs (`ThreadProjection.thread`). */
type ThreadLookup = (
  id: string,
) => { readonly doc: Pick<ThreadDoc, "rootId" | "title" | "deletedAt"> } | undefined;

/**
 * Refs for `activeRuns` (`RunsFeature.activity().active`), in id order. A run whose thread is unknown or
 * deleted is left out.
 */
export function runningThreadRefs({
  activeRuns,
  thread,
}: {
  activeRuns: readonly string[];
  thread: ThreadLookup;
}): LiveThreadRef[] {
  const refs: LiveThreadRef[] = [];
  for (const id of activeRuns) {
    const found = thread(id);
    if (found === undefined || found.doc.deletedAt !== undefined) continue;
    refs.push({ id, rootId: found.doc.rootId, title: found.doc.title, reason: "running" });
  }
  return refs.sort((a, b) => Number(a.id) - Number(b.id));
}
