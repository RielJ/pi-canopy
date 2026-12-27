/**
 * The card that asks the user to close a session once every session it started is finished. It shows
 * the summary the agent proposed (`propose-complete.ts`), else canopy's own words. Canopy's words are
 * worked out on every read and never stored, so they go when a session is open again.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { ThreadRecord, ThreadRecords, TreeRecord } from "../records/thread-records";
import type { StartedCount } from "./started-sessions";

/** Once the user answered the card, only a session started after that brings it back. */
export const mayAskToClose = (
  head: Pick<ThreadRecord, "completionDismissedAt">,
  started: readonly Pick<TreeRecord, "createdAt">[],
): boolean => {
  const { completionDismissedAt } = head;
  return (
    completionDismissedAt === null ||
    started.some(({ createdAt }) => createdAt > completionDismissedAt)
  );
};

export function allFinishedText({ settled, merged }: StartedCount): string {
  const closed = settled - merged;
  const parts = [
    ...(merged > 0 ? [`${merged} merged`] : []),
    ...(closed > 0 ? [`${closed} closed without merging`] : []),
  ];
  return `All sessions finished: ${parts.join(", ")}.`;
}

export interface FinishNews {
  /**
   * Whether the session is still to hear that one it started is finished. Its turn about that comes
   * first: the agent can propose a summary of its own.
   */
  isOnItsWay(starterId: ThreadId): boolean;
  /** Runs the close or merge of a started session, up to the message to its starter. */
  during<T>(treeId: ThreadId, work: () => Promise<T>): Promise<T>;
}

export function createFinishNews({
  records,
  isPending,
}: {
  records: Pick<ThreadRecords, "getTree" | "touch">;
  /** Whether a message to the session did not reach it yet. */
  isPending: (threadId: ThreadId) => boolean;
}): FinishNews {
  /** How many started sessions of each starter are being closed or merged. */
  const running = new Map<ThreadId, number>();
  return {
    isOnItsWay: (starterId) => running.has(starterId) || isPending(starterId),
    async during(treeId, work) {
      const starterId = records.getTree(treeId)?.driverId ?? null;
      if (starterId === null) return work();
      running.set(starterId, (running.get(starterId) ?? 0) + 1);
      try {
        return await work();
      } finally {
        const left = (running.get(starterId) ?? 1) - 1;
        if (left > 0) running.set(starterId, left);
        else running.delete(starterId);
        // Without a message no turn follows, so nothing else shows the card.
        records.touch(starterId);
      }
    },
  };
}
