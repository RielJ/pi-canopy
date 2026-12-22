/**
 * Listening to a thread's harness session for the sync topics. The harness is found through the
 * registry by the tree's harness id; core never branches on it (AR-2).
 */
import type { Capabilities } from "@pi-canopy/shared/harness";
import type { HarnessEvent, HarnessEventListener } from "@/features/harness/port/events";
import type { Harness, Unsubscribe } from "@/features/harness/port/harness";
import type { SessionId } from "@/features/harness/port/ids";
import type { HarnessRegistry } from "@/features/harness/registry/registry";
import type { ThreadRecord, ThreadRecords } from "../records/thread-records";

/** Events after which the session's activity (running, compacting, background, idle) may differ. */
export function isActivityEvent(event: HarnessEvent): boolean {
  switch (event.type) {
    case "turnStarted":
    case "turnEnded":
    case "backgroundBusy":
    case "backgroundProgress":
    case "backgroundIdle":
    case "compactionStarted":
    case "compactionEnded":
      return true;
    default:
      return false;
  }
}

export type WatchedSession = {
  readonly sessionId: SessionId;
  readonly harness: Harness;
  readonly capabilities: Capabilities;
  readonly unsubscribe: Unsubscribe;
};

/**
 * Subscribes `listener` to the thread's session. Null when the thread has no session yet, or its
 * harness is not registered or does not know the session.
 */
export function watchSession(args: {
  readonly records: ThreadRecords;
  readonly registry: HarnessRegistry;
  readonly thread: ThreadRecord;
  readonly listener: HarnessEventListener;
}): WatchedSession | null {
  const { records, registry, thread, listener } = args;
  const { sessionId } = thread;
  if (sessionId === null) return null;
  const tree = records.getTree(thread.treeId);
  if (tree === undefined) return null;
  const harness = registry.get(tree.harness);
  const capabilities = registry.capabilities(tree.harness);
  if (!harness.ok || !capabilities.ok) return null;
  const subscribed = harness.value.subscribe({ sessionId, listener });
  if (!subscribed.ok) return null;
  return {
    sessionId,
    harness: harness.value,
    capabilities: capabilities.value,
    unsubscribe: subscribed.value,
  };
}
