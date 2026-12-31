/**
 * New work of a node that others already built on (N5): a done node was reopened and is done again,
 * or work landed inside a done lead. The nodes that started from the earlier work do not get the new
 * work by themselves, so their leads are told. Canopy reopens none of them: that could restart a
 * large part of the tree.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import { canopyNote, idAndTitle } from "../messages/node-texts";
import type { ThreadRecord, ThreadRecords } from "../records/thread-records";
import type { NodeOutbox } from "../sessions/node-outbox";
import { byThreadId, runningLead } from "./paused";

/** Run it in the batch that marks `node` done, before that starts the nodes that waited for it. */
export function tellRedone(
  {
    records,
    outbox,
  }: {
    readonly records: Pick<ThreadRecords, "listThreads">;
    readonly outbox: Pick<NodeOutbox, "post">;
  },
  node: ThreadRecord,
): void {
  const members = byThreadId(records.listThreads({ treeId: node.treeId, archived: true }));
  const byLead = new Map<ThreadId, ThreadRecord[]>();
  for (const other of members.values()) {
    // One that started early is not in here: its lead chose to do without this work.
    if (!other.dependsOn.includes(node.id)) continue;
    // It only got one thing from it, and `hand_over` sends that again.
    if (other.handOvers[node.id] !== undefined) continue;
    if (other.lifecycle !== "active" && other.lifecycle !== "completed") continue;
    const leadId = runningLead(other, members);
    if (leadId !== undefined) byLead.set(leadId, [...(byLead.get(leadId) ?? []), other]);
  }
  for (const [leadId, nodes] of byLead) {
    const lines = nodes.map(
      (each) => `- ${idAndTitle(each)}${each.lifecycle === "completed" ? " (done)" : ""}`,
    );
    outbox.post({
      // The count: the node can be redone again, with other work.
      key: `redone:${node.id}:${node.messageCount}:${leadId}`,
      threadId: leadId,
      text: canopyNote(
        `${idAndTitle(node)} has new work. These nodes started before it and do not have it:\n\n` +
          `${lines.join("\n")}\n\nCheck whether the new work changes anything for them. If it ` +
          "does, give a node that still runs a new brief with `update_node`, and add a node after " +
          "one that is done. If it does not, there is nothing to do.",
      ),
    });
  }
}
