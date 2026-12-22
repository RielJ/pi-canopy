/** Listens to the sessions of whole trees for one subscription, for status changes. */
import type { ThreadId, TreeId } from "@pi-canopy/shared/keys";
import type { HarnessRegistry } from "@/features/harness/registry/registry";
import type { ThreadRecord, ThreadRecords } from "../records/thread-records";
import { isActivityEvent, watchSession, type WatchedSession } from "./session-watch";

export type ActivityWatch = {
  /** Listens to every session of the tree not listened to yet. Call again when the tree changed. */
  watchTree(treeId: TreeId): void;
  close(): void;
};

export function createActivityWatch({
  records,
  registry,
  includes = () => true,
  onActivity,
}: {
  readonly records: ThreadRecords;
  readonly registry: HarnessRegistry;
  /** The threads to listen to. Default: all of the tree. */
  readonly includes?: (thread: ThreadRecord) => boolean;
  /** A session of the tree may show another status now. Not called after `close`. */
  readonly onActivity: (treeId: TreeId) => void;
}): ActivityWatch {
  const sessions = new Map<ThreadId, WatchedSession>();
  let closed = false;
  return {
    watchTree(treeId) {
      if (closed) return;
      for (const thread of records.listThreads({ treeId, archived: true })) {
        if (sessions.has(thread.id) || !includes(thread)) continue;
        const watched = watchSession({
          records,
          registry,
          thread,
          listener: (event) => {
            if (!closed && isActivityEvent(event)) onActivity(treeId);
          },
        });
        if (watched !== null) sessions.set(thread.id, watched);
      }
    },
    close() {
      closed = true;
      for (const watched of sessions.values()) watched.unsubscribe();
      sessions.clear();
    },
  };
}
