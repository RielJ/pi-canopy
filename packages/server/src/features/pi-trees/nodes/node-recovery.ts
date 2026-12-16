/**
 * Resuming a pi node whose host died mid-run (option1-rewrite.md "Durability", slice 37). The host
 * that reopens the session file closes the tool calls left open (`host/.../sessions/repair.ts`);
 * this queues the prompt that tells the node what happened, so it picks its work back up.
 *
 * The note goes through the outbox, so it is delivered once the dead host's file lock goes stale
 * and survives a server restart before then. Its request id names the crash time: a second crash
 * queues a second note, and a replay of the same crash adds nothing.
 */
import { enqueueDeliveries } from "@/features/engine/outbox/outbox";
import type { Store } from "@/features/store/open-store";

export function interruptedNote(at: number): string {
  return (
    `Your previous turn was interrupted at ${new Date(at).toISOString()}: the pi host running ` +
    "this session stopped. Tool calls that were running then are marked as not finished; their " +
    "effects are unknown. Check `git status` and the files you were changing before you continue."
  );
}

export function queueInterruptedNote({
  store,
  nodeId,
  at,
}: {
  readonly store: Store;
  readonly nodeId: string;
  readonly at: number;
}): void {
  store.transaction((tx) => {
    // A note already waiting covers this crash too.
    const waiting = tx.db
      .prepare(
        "SELECT 1 FROM outbox WHERE node_id = ? AND state = 'pending' AND request_id LIKE 'interrupted:%'",
      )
      .get(nodeId);
    if (waiting !== undefined) return;
    enqueueDeliveries(
      tx,
      [
        {
          nodeId,
          requestId: `interrupted:${nodeId}:${at}`,
          kind: "prompt",
          text: interruptedNote(at),
          whenBusy: "followUp",
        },
      ],
      at,
    );
  });
}
