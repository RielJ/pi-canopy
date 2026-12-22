/** A child's state is its lifecycle; these are the names the model sees and what they mean. */
import type { ThreadLifecycle } from "@pi-canopy/shared/threads/thread-fields";
import type { ThreadRecord } from "../records/thread-records";

const STATE_NAMES: Record<ThreadLifecycle, string> = {
  draft: "waiting",
  active: "started",
  completed: "done",
  dropped: "dropped",
};

export const stateName = (thread: Pick<ThreadRecord, "lifecycle">): string =>
  STATE_NAMES[thread.lifecycle];

/**
 * Its parent waits for its report, so it takes a place in the wave and is reminded to report. Not a
 * head, and not what the user made for themselves: a fork has no brief, and a side quest has one
 * that its parent never sees.
 */
export const isAwaited = (thread: ThreadRecord): thread is ThreadRecord & { brief: string } =>
  thread.parentId !== null && thread.brief !== null && thread.kind !== "side_quest";

/** Not done and not dropped: it can still run, and it holds up what depends on it. */
export const isOpen = (thread: Pick<ThreadRecord, "lifecycle">): boolean =>
  thread.lifecycle === "draft" || thread.lifecycle === "active";
