/**
 * Which children start next.
 *
 * - A child starts when everything it depends on is done or handed over, and only while fewer than
 *   the project's build limit of the tree's children run. The rest wait, in the order they were proposed. A
 *   parked or blocked child does not count; after its answer, or the message that helps it, it runs
 *   again even when the wave is full.
 * - What never comes pauses it (`paused.ts`).
 * - Whoever owes a new thing to another node is told at the same moments (`hand-over.ts`).
 * - None starts while the head waits to move into its worktree: their work lands on its branch.
 * - Settling a child starts what it unblocked and nothing further: a node behind a node behind it
 *   waits for that node to finish.
 */
import type { ThreadId, TreeId } from "@pi-canopy/shared/keys";
import type { NodeWaits } from "../cards/node-waits";
import { briefText } from "../messages/node-texts";
import { continuedBy, type ThreadRecord, type ThreadRecords } from "../records/thread-records";
import type { NodeOutbox } from "../sessions/node-outbox";
import { isAwaited, isBlocked } from "./child-state";
import { owedBy, tellOwed } from "./hand-over";
import { byThreadId, openWaits, pausedBy } from "./paused";

/** Children of one tree that may run at once, for a tree in the project at `repoPath`. */
export type ChildLimitOf = (repoPath: string) => number;

/** Which nodes wait to move into a worktree of their own (`editing/start-editing.ts`). */
export type PendingMoves = { readonly isPending: (threadId: ThreadId) => boolean };

/** What keeps the thread from starting: nodes it waits for, and those that pause it. */
export function openDeps(
  thread: ThreadRecord,
  records: Pick<ThreadRecords, "listThreads">,
): ThreadRecord[] {
  if (thread.dependsOn.length === 0) return [];
  const members = byThreadId(records.listThreads({ treeId: thread.treeId, archived: true }));
  return [...openWaits(thread, members), ...pausedBy(thread, members)];
}

/**
 * Marks one draft started and posts its brief, whatever it waits for, with what it owes, what it was
 * handed, and the reports of the nodes it waited for or comes after that are done. Runs inside a
 * batch.
 */
export function startChild(
  {
    records,
    outbox,
  }: {
    readonly records: Pick<
      ThreadRecords,
      "getThread" | "handedOverTo" | "listThreads" | "setHandOver" | "updateThread"
    >;
    readonly outbox: Pick<NodeOutbox, "post">;
  },
  child: ThreadRecord,
): void {
  records.updateThread({ id: child.id, patch: { lifecycle: "active" } });
  if (child.brief !== null) {
    const reports = continuedBy(child).flatMap((id) => {
      const from = records.getThread(id);
      if (from === undefined || from.report === null || from.lifecycle !== "completed") return [];
      return [{ from, text: from.report, notChecked: from.notChecked }];
    });
    const needs = Object.entries(child.needs).flatMap(([id, need]) => {
      const from = records.getThread(id);
      const isAll = child.handOvers[id] === undefined;
      return isAll && from?.lifecycle === "completed" ? [{ from, need }] : [];
    });
    const handedOver = records.handedOverTo(child.id).flatMap(({ from: id, text }) => {
      const from = records.getThread(id);
      const need = child.needs[id] ?? "what you waited for";
      return from === undefined ? [] : [{ from, need, text }];
    });
    const owed = owedBy(records, child);
    for (const { to } of owed) {
      records.setHandOver({ id: to.id, from: child.id, state: "told" });
    }
    outbox.post({
      key: `child-start:${child.id}`,
      threadId: child.id,
      text: briefText(
        { brief: child.brief, doneWhen: child.doneWhen },
        { reports, needs, owed, handedOver },
      ),
    });
  }
}

/**
 * Marks the ready children started and posts each its brief as the first message. Runs inside the
 * caller's batch; the outbox starts the sessions once it committed. Returns the ids it started.
 */
export function startReady({
  records,
  outbox,
  waits,
  editing,
  limitOf,
  treeId,
}: {
  readonly records: Pick<
    ThreadRecords,
    "getThread" | "getTree" | "handedOverTo" | "listThreads" | "setHandOver" | "updateThread"
  >;
  readonly outbox: Pick<NodeOutbox, "post">;
  readonly waits: Pick<NodeWaits, "isParked">;
  readonly editing: PendingMoves;
  readonly limitOf: ChildLimitOf;
  readonly treeId: TreeId;
}): ThreadId[] {
  const tree = records.getTree(treeId);
  if (tree === undefined || tree.closed !== null || editing.isPending(treeId)) return [];
  const members = records.listThreads({ treeId, archived: true });
  const byId = byThreadId(members);
  const children = members.filter(isAwaited).toSorted((a, b) => a.order - b.order);
  let running = children.filter(
    (child) => child.lifecycle === "active" && !waits.isParked(child.id) && !isBlocked(child),
  ).length;
  const limit = limitOf(tree.repo.path);
  const started: ThreadId[] = [];
  for (const child of children) {
    if (running >= limit) break;
    if (child.lifecycle !== "draft" || child.archived) continue;
    if (openWaits(child, byId).length > 0) continue;
    if (pausedBy(child, byId).length > 0) continue;
    startChild({ records, outbox }, child);
    running += 1;
    started.push(child.id);
  }
  tellOwed({ records, outbox }, treeId);
  return started;
}
