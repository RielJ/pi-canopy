/** A child's state is its lifecycle; these are the names the model sees and what they mean. */
import type { ThreadLifecycle } from "@pi-canopy/shared/threads/thread-fields";
import type { ThreadRecord } from "../records/thread-records";

const STATE_NAMES: Record<ThreadLifecycle, string> = {
  draft: "waiting",
  active: "started",
  completed: "done",
  dropped: "dropped",
};

type Reported = Pick<ThreadRecord, "lifecycle" | "reportedAt" | "reportResult">;

/** It reported that it cannot go on, and nothing reached it since (`unblock.ts`). */
export const isBlocked = (thread: Reported): boolean =>
  thread.lifecycle === "active" && thread.reportedAt !== null && thread.reportResult === "blocked";

export const stateName = (thread: Reported): string =>
  isBlocked(thread) ? "blocked" : STATE_NAMES[thread.lifecycle];

/**
 * What the user made of a node for themselves: a fork, which has no brief, or a draft of Split with
 * AI, which has one. Both keep the row they were made at.
 */
export const isUserFork = (thread: ThreadRecord): boolean =>
  thread.parentId !== null &&
  thread.kind === "fork" &&
  (thread.brief === null || thread.forkAnchor !== null);

/**
 * Its parent waits for its report, so it takes a place in the wave and is reminded to report. Not a
 * head, and not what the user made for themselves: a fork, or a side quest, whose brief its parent
 * never sees.
 */
export const isAwaited = (thread: ThreadRecord): thread is ThreadRecord & { brief: string } =>
  thread.parentId !== null &&
  thread.brief !== null &&
  thread.kind !== "side_quest" &&
  !isUserFork(thread);

/** Not done and not dropped: it can still run, and it holds up what depends on it. */
export const isOpen = (thread: Pick<ThreadRecord, "lifecycle">): boolean =>
  thread.lifecycle === "draft" || thread.lifecycle === "active";
