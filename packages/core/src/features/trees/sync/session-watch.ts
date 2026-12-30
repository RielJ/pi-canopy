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
import { commandWaitMs } from "../sessions/node-sessions";

/** How long the session still shows as waiting for a command it started; zero when it does not. */
export function shownCommandWaitMs({
  harness,
  sessionId,
}: Pick<ThreadSession, "harness" | "sessionId">): number {
  const now = Date.now();
  return commandWaitMs(harness.commandStarts({ sessionId }).map((startedAt) => now - startedAt));
}

/** Events after which the session's activity or the commands it waits for may differ. */
export function isActivityEvent(event: HarnessEvent): boolean {
  switch (event.type) {
    case "turnStarted":
    case "turnEnded":
    case "backgroundBusy":
    case "backgroundProgress":
    case "backgroundIdle":
    case "compactionStarted":
    case "compactionEnded":
    case "queueChanged":
    case "commandsChanged":
      return true;
    default:
      return false;
  }
}

export type ThreadSession = {
  readonly sessionId: SessionId;
  readonly harness: Harness;
  readonly capabilities: Capabilities;
};

export type WatchedSession = ThreadSession & { readonly unsubscribe: Unsubscribe };

/** The thread's session and its harness. Null without a session or a registered harness. */
export function sessionOf(args: {
  readonly records: ThreadRecords;
  readonly registry: HarnessRegistry;
  readonly thread: ThreadRecord;
}): ThreadSession | null {
  const { records, registry, thread } = args;
  const { sessionId } = thread;
  if (sessionId === null) return null;
  const tree = records.getTree(thread.treeId);
  if (tree === undefined) return null;
  const harness = registry.get(tree.harness);
  const capabilities = registry.capabilities(tree.harness);
  if (!harness.ok || !capabilities.ok) return null;
  return { sessionId, harness: harness.value, capabilities: capabilities.value };
}

/**
 * Subscribes `listener` to the thread's session. Null when the thread has no session yet, or its
 * harness is not registered or does not know the session. It also hears `commandsChanged` when a
 * command has run for so long that the session no longer waits for it.
 */
export function watchSession(args: {
  readonly records: ThreadRecords;
  readonly registry: HarnessRegistry;
  readonly thread: ThreadRecord;
  readonly listener: HarnessEventListener;
}): WatchedSession | null {
  const session = sessionOf(args);
  if (session === null) return null;
  const { sessionId, harness } = session;
  let limit: ReturnType<typeof setTimeout> | undefined;
  const watchLimit = () => {
    clearTimeout(limit);
    const waitMs = shownCommandWaitMs(session);
    if (waitMs === 0) return;
    limit = setTimeout(() => {
      watchLimit();
      args.listener({ type: "commandsChanged", sessionId });
    }, waitMs);
    limit.unref();
  };
  const subscribed = harness.subscribe({
    sessionId,
    listener: (event) => {
      // A turn shows as working, whatever its commands do.
      if (event.type === "turnStarted") clearTimeout(limit);
      if (event.type === "turnEnded" || event.type === "commandsChanged") watchLimit();
      args.listener(event);
    },
  });
  if (!subscribed.ok) return null;
  watchLimit();
  return {
    ...session,
    unsubscribe: () => {
      clearTimeout(limit);
      subscribed.value();
    },
  };
}
