/**
 * Threads (spec §3, §4 FR-1..FR-5, FR-12, FR-33, §5.2–§5.4): the `canopy.threads` document family,
 * create/list roots, list and patch threads, and the in-memory thread projection.
 *
 * ## Seam for M1.6 (runs) and M1.7 (sync, graph.patch)
 *
 * `main.ts` builds one `createThreadsFeature()` and passes it to the features that need it. A
 * feature listed after it calls `threads.projection()` in its own `routes` hook and gets a
 * {@link ThreadProjection}:
 *
 * - Reads: `thread(id)`, `threads()` (deleted rows included; filter on `doc.deletedAt`), and
 *   `status(id)`, which runs {@link deriveStatus} over the projection. Nothing else computes status.
 * - Changes: `subscribe(listener)` gets `{ kind: "upsert" | "remove", threadId }` synchronously
 *   after each change (row, message count, runtime), including dependents whose status may follow.
 *   Await `ready()` before the first read; it resolves once the startup scan is done.
 * - Runtime (M1.6): `setRuntimeSource((threadId) => ThreadRuntime)` installs run state (default
 *   {@link IDLE_RUNTIME}); call `runtimeChanged(threadId)` whenever it changes so listeners re-read.
 * - Fork groups (M2): `forkGroups(threadId)` and `forkGroup(groupId)` read each thread's
 *   `canopy.forks` document ({@link ForksDocs}); `deriveStatus` reads the open group from it.
 * - First message (M1.6): `POST /roots` stores `message` in {@link PendingFirstMessages}, keyed by
 *   root thread id. Send it with its `requestId` as the submission request id, then retire it.
 * - New threads (forks, side quests) need no call here: writing the `canopy.threads` row with
 *   {@link ThreadDocs} in the creating commit (`init`) is enough; the projection picks it up.
 */
export {
  deriveStatus,
  type ForkGroupProgress,
  IDLE_RUNTIME,
  isBlockingDependency,
  isRetired,
  type NeedsYouCause,
  type ThreadGraph,
  type ThreadNode,
  type ThreadRuntime,
} from "./derive-status";
export { createThreadsFeature, type ThreadsFeature, type ThreadsFeatureOptions } from "./feature";
export { forkGroupViews } from "./fork-views";
export { COMPLETION_PROMPT } from "./lifecycle";
export { SIDE_QUEST_BRIEF_HEADER } from "./side-quest-briefs";
export { SPLIT_HEADER, SPLIT_THREADS_TOOL_NAME } from "./split";
export {
  type LocatedForkGroup,
  type ProjectedThread,
  type ProjectionChange,
  type ProjectionListener,
  type ThreadProjection,
  type ThreadRuntimeSource,
} from "./projection";
export {
  type BranchRequestDoc,
  BranchRequests,
  Completions,
  ForksDocs,
  type PendingFirstMessageDoc,
  PendingFirstMessages,
  type RootRequestDoc,
  RootRequests,
  SideQuestBriefs,
  ThreadDocs,
} from "./thread-docs";
