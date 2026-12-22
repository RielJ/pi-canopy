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

/** Not done and not dropped: it can still run, and it holds up what depends on it. */
export const isOpen = (thread: Pick<ThreadRecord, "lifecycle">): boolean =>
  thread.lifecycle === "draft" || thread.lifecycle === "active";
