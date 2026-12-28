/**
 * What waited on a dropped node takes over what that node still waited for, so a drop never lets a
 * node start before that work is there. Shared by `remove_node` and the user's drop.
 *
 * The wait on the dropped node stays in the record: it holds nothing up now, and holds again when
 * the user reopens that node. No wait is removed because another one covers it.
 *
 * It cannot make a loop: a new wait only shortens a path that `dependsOn` already has.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { ThreadRecord, ThreadRecords } from "../records/thread-records";
import { isOpen } from "./child-state";

/** A draft, or a dropped draft, which the user can reopen. */
const canWait = ({ lifecycle, sessionId }: ThreadRecord): boolean =>
  lifecycle === "draft" || (lifecycle === "dropped" && sessionId === null);

/**
 * Marks open nodes of one tree dropped and passes on their waits. Runs inside a batch, before
 * anything starts.
 */
export function markDropped(
  records: Pick<ThreadRecords, "listThreads" | "updateThread">,
  dropped: readonly ThreadRecord[],
): void {
  const [first] = dropped;
  if (first === undefined) return;
  for (const { id } of dropped) records.updateThread({ id, patch: { lifecycle: "dropped" } });
  const members = records.listThreads({ treeId: first.treeId, archived: true });
  const byId = new Map(members.map((thread) => [thread.id, thread]));
  const gone = new Set(dropped.map(({ id }) => id));

  /** The open nodes behind the dropped ones it waits for, through every dropped node between. */
  function inherited(waiter: ThreadRecord): ThreadId[] {
    const found = new Set<ThreadId>();
    const seen = new Set<ThreadId>();
    const stack = waiter.dependsOn.filter((id) => gone.has(id));
    for (let at = stack.pop(); at !== undefined; at = stack.pop()) {
      if (seen.has(at)) continue;
      seen.add(at);
      const node = byId.get(at);
      if (node === undefined || node.id === waiter.id) continue;
      if (isOpen(node)) found.add(node.id);
      else if (node.lifecycle === "dropped") stack.push(...node.dependsOn);
    }
    return [...found].filter((id) => !waiter.dependsOn.includes(id));
  }

  for (const waiter of members) {
    if (!canWait(waiter)) continue;
    const added = inherited(waiter);
    if (added.length === 0) continue;
    records.updateThread({
      id: waiter.id,
      patch: { dependsOn: [...waiter.dependsOn, ...added] },
    });
  }
}
