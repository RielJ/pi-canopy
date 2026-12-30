/**
 * Which children start next.
 *
 * - A child starts when everything it depends on is done, and only while fewer than
 *   the project's build limit of the tree's children run. The rest wait, in the order they were proposed. A
 *   parked or blocked child does not count; after its answer, or the message that helps it, it runs
 *   again even when the wave is full.
 * - A dropped node it waits for pauses it, unless it only comes after that one (`paused.ts`).
 * - None starts while the head waits to move into its worktree: their work lands on its branch.
 * - Settling a child starts what it unblocked and nothing further: a node behind a node behind it
 *   waits for that node to finish.
 */
import type { ThreadId, TreeId } from "@pi-canopy/shared/keys";
import type { NodeWaits } from "../cards/node-waits";
import { briefText } from "../messages/node-texts";
import { continuedBy, type ThreadRecord, type ThreadRecords } from "../records/thread-records";
import type { NodeOutbox } from "../sessions/node-outbox";
import { isAwaited, isBlocked, isOpen } from "./child-state";
import { byThreadId, pausedBy } from "./paused";

/** Children of one tree that may run at once, for a tree in the project at `repoPath`. */
export type ChildLimitOf = (repoPath: string) => number;

/** Which nodes wait to move into a worktree of their own (`editing/start-editing.ts`). */
export type PendingMoves = { readonly isPending: (threadId: ThreadId) => boolean };

/** What keeps the thread from starting: open nodes it waits for, and dropped ones that pause it. */
export function openDeps(
  thread: ThreadRecord,
  records: Pick<ThreadRecords, "listThreads">,
): ThreadRecord[] {
  if (thread.dependsOn.length === 0) return [];
  const members = byThreadId(records.listThreads({ treeId: thread.treeId, archived: true }));
  const open = thread.dependsOn.flatMap((id) => members.get(id) ?? []).filter(isOpen);
  return [...open, ...pausedBy(thread, members)];
}

/**
 * Marks one draft started and posts its brief, whatever it waits for, with the reports of the nodes
 * it waited for or comes after that are done. Runs inside a batch.
 */
export function startChild(
  {
    records,
    outbox,
  }: {
    readonly records: Pick<ThreadRecords, "getThread" | "updateThread">;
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
      return from?.lifecycle === "completed" ? [{ from, need }] : [];
    });
    outbox.post({
      key: `child-start:${child.id}`,
      threadId: child.id,
      text: briefText({ brief: child.brief, doneWhen: child.doneWhen }, reports, needs),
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
  readonly records: Pick<ThreadRecords, "getThread" | "getTree" | "listThreads" | "updateThread">;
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
  const open = new Set(members.filter(isOpen).map((thread) => thread.id));
  const children = members.filter(isAwaited).toSorted((a, b) => a.order - b.order);
  let running = children.filter(
    (child) => child.lifecycle === "active" && !waits.isParked(child.id) && !isBlocked(child),
  ).length;
  const limit = limitOf(tree.repo.path);
  const started: ThreadId[] = [];
  for (const child of children) {
    if (running >= limit) break;
    if (child.lifecycle !== "draft" || child.archived) continue;
    if (child.dependsOn.some((dep) => open.has(dep))) continue;
    if (pausedBy(child, byId).length > 0) continue;
    startChild({ records, outbox }, child);
    running += 1;
    started.push(child.id);
  }
  return started;
}
