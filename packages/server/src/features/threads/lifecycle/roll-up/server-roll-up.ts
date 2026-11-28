/**
 * Tree workflow K6: which sub-heads the server rolls up, and the children it reads.
 *
 * A HEAD-led sub-head is ready when it is active and between turns, it has at least one fork
 * group, none is open, and no child needs it (`needsParent`). Its settle then sent it no turn (K5), so without the
 * server's roll-up the tree would stop there.
 */
import type { Note } from "@pi-canopy/shared/journal/journal";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import { isHeadLed } from "@pi-canopy/shared/threads/thread-fields";
import type { ThreadStatus } from "@pi-canopy/shared/threads/thread-status";
import type { ForkGroup } from "@pi-canopy/shared/threads/fork-group";
import { needsParent } from "./needs-parent";
import type { RollUpChild } from "./roll-up-writer";

export type RollUpView = {
  thread(id: string): { readonly doc: ThreadDoc } | undefined;
  forkGroups(threadId: string): readonly ForkGroup[];
  status(id: string): ThreadStatus | undefined;
};

/**
 * A sub-head the server may roll up is between turns with nothing open: not running, completing,
 * or waiting on a question. A sub-head mid-turn (say, one that just dropped a failed child) writes
 * its own roll-up.
 */
const IDLE_KINDS: ReadonlySet<ThreadStatus["kind"]> = new Set(["idle", "waiting"]);

/** The children of sub-head `threadId` the roll-up covers: every branch of every group, in order. */
function childIds(view: RollUpView, threadId: string): string[] {
  return view.forkGroups(threadId).flatMap((group) => group.branchIds);
}

/** Whether the server should roll up `threadId` now. */
export function rollUpReady(view: RollUpView, threadId: string): boolean {
  const row = view.thread(threadId)?.doc;
  if (row === undefined || row.deletedAt !== undefined || row.lifecycle !== "active") return false;
  if (row.kind !== "fork" || row.mode !== "discuss") return false;
  const status = view.status(threadId)?.kind;
  if (status === undefined || !IDLE_KINDS.has(status)) return false;
  const root = view.thread(row.rootId)?.doc;
  if (root === undefined || !isHeadLed(root)) return false;
  const groups = view.forkGroups(threadId);
  if (groups.length === 0 || groups.some((group) => group.state === "open")) return false;
  const ids = childIds(view, threadId);
  return (
    ids.length > 0 &&
    ids.every((id) => {
      const child = view.thread(id)?.doc;
      return child === undefined || !needsParent(child);
    })
  );
}

/** The roll-up's children, with each Done child's note from `noteOf`. Deleted children are skipped. */
export async function rollUpChildren(
  view: RollUpView,
  threadId: string,
  noteOf: (row: ThreadDoc) => Promise<Note | undefined>,
): Promise<RollUpChild[]> {
  const children: RollUpChild[] = [];
  for (const id of childIds(view, threadId)) {
    const row = view.thread(id)?.doc;
    if (row === undefined || row.deletedAt !== undefined) continue;
    const dropped = row.lifecycle === "dropped";
    children.push({
      title: row.title,
      outcome: dropped ? "dropped" : "done",
      note: dropped ? undefined : await noteOf(row),
      summary: row.summary,
      dropReason: row.dropReason,
    });
  }
  return children;
}
