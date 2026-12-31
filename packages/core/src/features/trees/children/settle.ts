/**
 * When a child is done: it reported `done`, it is quiet, and its work is on the branch above it
 * (`landing/land-child.ts`). Quiet means all of these hold:
 *
 * - its session runs no turn and no background work: a node whose subagents still run is not done;
 * - no message from canopy to it waits, which would run it again;
 * - it is not parked on a question;
 * - none of the children it proposed is open: a lead waits for their reports.
 *
 * A child whose work conflicts, or fails the project's checks, stays open and is told so; its next
 * quiet moment lands it again.
 *
 * Done starts the children that waited on it in the same transaction.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { Logger } from "pino";
import type { CommandFailure } from "@/features/previews/run-command";
import type { NodeWaits } from "../cards/node-waits";
import type { ChildLanding, ChildLandResult } from "../landing/land-child";
import {
  canopyNote,
  checksFailedText,
  conflictText,
  idAndTitle,
  nodeName,
} from "../messages/node-texts";
import type { ThreadRecord, ThreadRecords } from "../records/thread-records";
import type { NodeOutbox } from "../sessions/node-outbox";
import type { NodeSessions } from "../sessions/node-sessions";
import type { Worktrees } from "../worktrees/worktrees";
import type { ChildNotes } from "./child-notes";
import { isAwaited, isBlocked, isOpen } from "./child-state";
import { owedBy, tellNeverComes } from "./hand-over";
import { tellRedone } from "./redone";
import { type ChildLimitOf, type PendingMoves, startReady } from "./start-ready";

/** Conflict notes one child gets before its parent is told instead. */
export const MAX_CONFLICT_NOTES = 3;
/** Notes about failing checks one child gets before its parent decides instead. */
export const MAX_CHECK_NOTES = 3;

export type SettleDeps = {
  readonly records: ThreadRecords;
  readonly outbox: Pick<NodeOutbox, "isPending" | "post">;
  readonly sessions: Pick<NodeSessions, "awaitsCommand" | "isQuiet">;
  readonly landing: ChildLanding;
  readonly notes: ChildNotes;
  readonly waits: Pick<NodeWaits, "isParked">;
  readonly editing: PendingMoves;
  readonly limitOf: ChildLimitOf;
  readonly worktrees: Pick<Worktrees, "markLanded">;
  readonly log: Logger;
};

/** `told`: the child stays open and a message waits in the outbox. */
export type Settled = "done" | "told" | "open";

export type Child = ThreadRecord & { readonly parentId: ThreadId };

/** A child that started and is not done yet. */
export const isStarted = (thread: ThreadRecord): thread is Child =>
  thread.parentId !== null && thread.lifecycle === "active";

/** Its open children it waits for: not the user's forks and side quests. */
export const openBelow = (
  records: Pick<ThreadRecords, "listThreads">,
  { id, treeId }: ThreadRecord,
): ThreadRecord[] =>
  records
    .listThreads({ treeId, archived: true })
    .filter((other) => other.parentId === id && isAwaited(other) && isOpen(other));

/** The started child when nothing in canopy's records holds it: only its session can be busy. */
export function unheldChild(
  { records, outbox, waits }: Pick<SettleDeps, "records" | "outbox" | "waits">,
  threadId: ThreadId,
): Child | undefined {
  const thread = records.getThread(threadId);
  if (thread === undefined || !isStarted(thread) || outbox.isPending(threadId)) return undefined;
  if (waits.isParked(threadId)) return undefined;
  if (records.getTree(thread.treeId)?.closed !== null) return undefined;
  return openBelow(records, thread).length > 0 ? undefined : thread;
}

/** Tells the child about its conflict, or its parent once the child had enough notes. */
function tellConflict(notes: ChildNotes, child: Child, files: readonly string[]): Settled {
  const threadId = child.id;
  if (notes.count(threadId, "conflict") < MAX_CONFLICT_NOTES) {
    notes.send({
      threadId,
      kind: "conflict",
      to: threadId,
      text: conflictText(files),
    });
    return "told";
  }
  if (notes.count(threadId, "conflict_told") > 0) return "open";
  const list = files.map((file) => `- \`${file}\``).join("\n");
  notes.send({
    threadId,
    kind: "conflict_told",
    to: child.parentId,
    text: canopyNote(
      `${nodeName(child)} is not done: its work conflicts with the branch it ` +
        `lands on, and it did not resolve that after ${MAX_CONFLICT_NOTES} notes. Files:\n\n${list}` +
        `\n\nIts worktree is \`${child.worktreePath}\`. Change its brief with update_node, or give ` +
        "up on it with remove_node.",
    ),
  });
  return "told";
}

/** Tells the child what fails, or its parent once the child had enough notes. */
function tellUnfit(notes: ChildNotes, child: Child, failures: readonly CommandFailure[]): Settled {
  const threadId = child.id;
  if (notes.count(threadId, "check") < MAX_CHECK_NOTES) {
    notes.send({ threadId, kind: "check", to: threadId, text: checksFailedText(failures) });
    return "told";
  }
  if (notes.count(threadId, "check_told") > 0) return "open";
  const list = failures.map(({ command, how }) => `- \`${command}\` ${how}`).join("\n");
  notes.send({
    threadId,
    kind: "check_told",
    to: child.parentId,
    text: canopyNote(
      `${nodeName(child)} is not done: the project's checks still fail on its work after ` +
        `${MAX_CHECK_NOTES} notes, so it was not merged.\n\n${list}\n\nIts worktree is ` +
        `\`${child.worktreePath}\`. Change its brief with update_node, merge its work as it is ` +
        "with merge_anyway, or give up on it with remove_node.",
    ),
  });
  return "told";
}

function tellFailure(notes: ChildNotes, child: Child, message: string): Settled {
  if (notes.count(child.id, "failure_told") > 0) return "open";
  notes.send({
    threadId: child.id,
    kind: "failure_told",
    to: child.parentId,
    text: canopyNote(
      `${nodeName(child)} reported, but git failed while its work landed: ` +
        `${message}\n\nIt stays open. Canopy tries again when a node in this tree is added, changed ` +
        "or done.",
    ),
  });
  return "told";
}

/**
 * Lands the child's work, and tells its parent when a command it left running can still write files.
 * It does not wait: a dev server would hold up the nodes that wait for this one.
 */
export async function landWork(
  { sessions, landing }: Pick<SettleDeps, "sessions" | "landing">,
  child: Child,
  options: Parameters<ChildLanding["land"]>[1],
): Promise<ChildLandResult> {
  // Asked first: one that ends during the merge can have written too late for it.
  const awaitsCommand = await sessions.awaitsCommand(child.id);
  const landed = await landing.land(child, options);
  if (!awaitsCommand || (landed.kind !== "landed" && landed.kind !== "kept")) return landed;
  const note =
    "When its work was committed, a command it started still ran. What that command wrote after " +
    `that is only in \`${child.worktreePath}\`.`;
  return { ...landed, note: landed.note === undefined ? note : `${landed.note} ${note}` };
}

/** Marks the child done, or tells who has to act on what git said. Runs inside a batch. */
export function applyLanding(
  {
    records,
    outbox,
    notes,
    waits,
    editing,
    limitOf,
    worktrees,
  }: Pick<
    SettleDeps,
    "records" | "outbox" | "notes" | "waits" | "editing" | "limitOf" | "worktrees"
  >,
  child: Child,
  landed: ChildLandResult,
): Settled {
  const { id: threadId } = child;
  switch (landed.kind) {
    case "conflict":
      return tellConflict(notes, child, landed.files);
    case "unfit":
      return tellUnfit(notes, child, landed.failures);
    case "stopped":
      return "open";
    case "failed":
      return tellFailure(notes, child, landed.message);
    case "kept":
      outbox.post({
        // The count: a node that was reopened can be done again, with other work.
        key: `child-branch:${threadId}:${child.messageCount}`,
        threadId: child.parentId,
        text: canopyNote(`${nodeName(child)} is done. ${landed.note}`),
      });
      notes.takeMerged(threadId);
      tellRedone({ records, outbox }, child);
      break;
    case "landed":
      // Before `completed`, so cleanup removes the folder.
      worktrees.markLanded(threadId);
      if (notes.takeMerged(threadId)) tellRedone({ records, outbox }, child);
      if (landed.note !== undefined) {
        outbox.post({
          key: `child-checks:${threadId}:${child.messageCount}`,
          threadId: child.parentId,
          text: canopyNote(`${nodeName(child)} is done. ${landed.note}`),
        });
      }
      break;
    case "nothing":
      break;
    default: {
      const _exhaustive: never = landed;
      return _exhaustive;
    }
  }
  // Only the user's word makes a node done that still owes something: `report` refuses it.
  const waiting = owedBy(records, child);
  records.updateThread({ id: threadId, patch: { lifecycle: "completed" } });
  tellNeverComes(
    { records, outbox },
    {
      from: child,
      waiting,
      why: `${idAndTitle(child)} is done, but it did not hand over what other nodes need from it.`,
      key: `${threadId}:${child.messageCount}`,
    },
  );
  startReady({ records, outbox, waits, editing, limitOf, treeId: child.treeId });
  return "done";
}

/** Lands the child and marks it done when it reported `done` and is quiet. One call at a time per child. */
export async function settleWhenQuiet(deps: SettleDeps, threadId: ThreadId): Promise<Settled> {
  const { records, sessions, log } = deps;
  const releasable = (): Child | undefined => {
    const child = unheldChild(deps, threadId);
    return child === undefined || child.reportedAt === null || isBlocked(child) ? undefined : child;
  };
  if (releasable() === undefined || !(await sessions.isQuiet(threadId))) return "open";
  const before = releasable();
  if (before === undefined) return "open";
  /** The child, unless it was moved or got a message since. */
  const unchanged = (): Child | undefined => {
    const child = releasable();
    if (child === undefined || child.parentId !== before.parentId) return undefined;
    return child.messageCount === before.messageCount ? child : undefined;
  };
  const landed: ChildLandResult = await landWork(deps, before, {
    isCurrent: () => unchanged() !== undefined,
    runsChecks: true,
  });
  if (landed.kind === "failed") {
    log.error({ threadId, problem: landed.message }, "a child's work did not land");
  }
  if (!(await sessions.isQuiet(threadId))) return "open";

  return records.batch((): Settled => {
    // Moved or messaged while git ran: what landed may be the wrong work, or on the wrong branch.
    // The move's kick, or the end of the turn that message started, settles it again.
    const child = unchanged();
    return child === undefined ? "open" : applyLanding(deps, child, landed);
  });
}
