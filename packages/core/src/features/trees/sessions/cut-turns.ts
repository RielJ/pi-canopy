/**
 * A turn whose harness process stopped goes on without the user: the node gets one message that
 * tells it to continue. The process can stop while the server runs (`cutOff`), or both stop
 * together, and then only the node's last turn says that one was running (`recover`).
 *
 * A turn that itself makes the process stop must not run forever. A resumed turn that is cut off
 * again is resumed only when it finished a tool call, and at most `MAX_RESUMES` times in a row.
 *
 * The user's Stop wins over all of this (`stop`): a node whose stop is on record is never resumed.
 */
import { randomUUID } from "node:crypto";
import type { ThreadId, TreeId } from "@pi-canopy/shared/keys";
import type { Logger } from "pino";
import type { TranscriptEntry } from "@/features/harness/port/transcript";
import type { NodeWaits } from "../cards/node-waits";
import type { ChildNotes } from "../children/child-notes";
import { isAwaited } from "../children/child-state";
import type { Editing } from "../editing/start-editing";
import { canopyNote, nodeName } from "../messages/node-texts";
import type { LastTurn } from "../records/last-turn";
import type { ThreadRecord, ThreadRecords } from "../records/thread-records";
import { type NodeOutbox, RESUME_PREFIX } from "./node-outbox";
import type { NodeSessions } from "./node-sessions";

const MAX_RESUMES = 3;

export interface CutTurns {
  /** The node's process stopped during its turn. Posts what follows from that; flush after it. */
  cutOff(threadId: ThreadId): void;
  /** Does the same for the tree's turns that stopped while no server ran. Never rejects. */
  recover(treeId: TreeId): Promise<void>;
  /** Stops the node's turn with `abort`, and also when that turn was cut off and is to go on. */
  stop(threadId: ThreadId, abort: () => Promise<void>): Promise<void>;
  /** Whether a `stop` of the node is on its way: a turn that ends now was stopped by it. */
  isStopping(threadId: ThreadId): boolean;
}

/** The last turn did not end, as far as the records say. */
const isUnended = (turn: LastTurn | null): turn is LastTurn =>
  turn?.state.kind === "started" || turn?.state.kind === "running";

/** Whether the server saw the turn start and not end. A turn from before `startedAt` never counts. */
const isOpenTurn = ({ state }: LastTurn): boolean =>
  (state.kind === "started" || state.kind === "running") && state.startedAt !== undefined;

/** The transcript's last reply when it ended its turn. */
function finishedReply(entries: readonly TranscriptEntry[]) {
  const last = entries.findLast(({ kind }) => kind === "user" || kind === "assistant");
  if (last?.kind !== "assistant" || (last.end ?? "done") !== "done") return undefined;
  return last.parts.some(({ type }) => type === "toolCall") ? undefined : last;
}

export function createCutTurns({
  records,
  outbox,
  sessions,
  notes,
  waits,
  editing,
  wentQuiet,
  log,
  now,
}: {
  records: ThreadRecords;
  outbox: Pick<NodeOutbox, "cancelResume" | "holdBack" | "isPending" | "post">;
  sessions: Pick<NodeSessions, "ensureSession" | "isHeld">;
  notes: Pick<ChildNotes, "count" | "send" | "setAborted">;
  waits: Pick<NodeWaits, "isParked">;
  editing: Pick<Editing, "isPending">;
  /** A turn ended without an event of the harness. */
  wentQuiet: (threadId: ThreadId) => void;
  log: Logger;
  now: () => number;
}): CutTurns {
  const stopping = new Set<ThreadId>();

  /** The node, unless something else wakes it (a waiting message, an answer) or nothing should. */
  function resumable(threadId: ThreadId): (ThreadRecord & { lastTurn: LastTurn }) | undefined {
    const thread = records.getThread(threadId);
    if (thread === undefined || thread.lastTurn === null) return undefined;
    // A completed node can run again: the user can still talk to it.
    if (thread.lifecycle === "draft" || thread.lifecycle === "dropped") return undefined;
    if (thread.archived || thread.sessionId === null) return undefined;
    if (records.getTree(thread.treeId)?.closed !== null) return undefined;
    if (notes.count(threadId, "aborted") > 0) return undefined;
    if (outbox.isPending(threadId) || waits.isParked(threadId)) return undefined;
    // Its move needs a quiet node, and tells it to go on in the new folder.
    if (editing.isPending(threadId)) return undefined;
    return { ...thread, lastTurn: thread.lastTurn };
  }

  function giveUp(thread: ThreadRecord & { lastTurn: LastTurn }): void {
    const { id: threadId, parentId, lastTurn } = thread;
    records.updateThread({
      id: threadId,
      patch: {
        lastTurn: {
          by: lastTurn.by,
          state: {
            kind: "failed",
            message:
              "The agent's process stopped again after canopy let it go on. " +
              "Send a message to try once more.",
            cut: "process",
          },
        },
      },
    });
    if (parentId === null || !isAwaited(thread) || thread.reportedAt !== null) return;
    if (notes.count(threadId, "silence_told") > 0) return;
    notes.send({
      threadId,
      kind: "silence_told",
      to: parentId,
      text: canopyNote(
        `${nodeName(thread)} stopped without a report: its process stopped during its turn, and ` +
          "again after canopy let it go on. It stays open, and what depends on it waits. Change " +
          "its brief with update_node, or give up on it with remove_node.",
      ),
    });
  }

  function cutOff(threadId: ThreadId): void {
    records.batch(() => {
      const thread = resumable(threadId);
      if (thread === undefined) return;
      const { by, resumes } = thread.lastTurn;
      if (resumes !== undefined && (!resumes.progressed || resumes.count >= MAX_RESUMES)) {
        giveUp(thread);
        return;
      }
      outbox.post({
        key: `${RESUME_PREFIX}${randomUUID()}`,
        threadId,
        text: canopyNote(
          "Your process stopped in the middle of your turn and runs again now. Go on where you " +
            "were. A command that was running may have stopped halfway: check what it did before " +
            "you run it again.",
        ),
      });
      // Open, not failed: the turn goes on, so nobody has to act on it.
      records.updateThread({
        id: threadId,
        patch: {
          lastTurn: {
            by,
            state: { kind: "started", startedAt: now() },
            resumes: { count: (resumes?.count ?? 0) + 1, progressed: false },
          },
        },
      });
    });
  }

  async function recoverOne(threadId: ThreadId): Promise<void> {
    const openTurn = (): LastTurn | undefined => {
      const turn = resumable(threadId)?.lastTurn;
      return turn !== undefined && isOpenTurn(turn) ? turn : undefined;
    };
    const before = openTurn();
    // A held session's process lives, and its turn with it.
    if (before === undefined || (await sessions.isHeld(threadId))) return;
    const session = await sessions.ensureSession(threadId);
    if (!session.ok) {
      log.warn({ threadId, problem: session.error.message }, "a cut turn was not resumed");
      return;
    }
    const { harness, sessionId } = session.value;
    const entries = await harness.transcript({ sessionId });
    if (!entries.ok) return;
    // A message can reach the node while the harness answers.
    if (JSON.stringify(openTurn()) !== JSON.stringify(before)) return;
    const reply = finishedReply(entries.value);
    if (reply === undefined) {
      cutOff(threadId);
      return;
    }
    const state = { kind: "completed", endedAt: reply.at ?? now() } as const;
    records.updateThread({ id: threadId, patch: { lastTurn: { by: before.by, state } } });
  }

  function endAsAborted({ id, archived, lastTurn }: ThreadRecord): void {
    // Not for an archived node, like at any turn end (`node-runtime.ts`). Its note keeps it stopped.
    if (archived || !isUnended(lastTurn)) return;
    const { by } = lastTurn;
    records.updateThread({ id, patch: { lastTurn: { by, state: { kind: "aborted" } } } });
  }

  /** Before the abort: from here on nothing resumes the node. True when a resume was taken back. */
  function takeBack(threadId: ThreadId): boolean {
    return records.batch(() => {
      const isTakenBack = outbox.cancelResume(threadId);
      const thread = records.getThread(threadId);
      if (thread === undefined || (!isTakenBack && !isUnended(thread.lastTurn))) return false;
      // The stop of a closed tree is not the user's Stop of the node (F93).
      if (records.getTree(thread.treeId)?.closed === null) {
        notes.setAborted(threadId, true);
        // On record before the abort: a server that stops here must not start the node again.
        if (!isTakenBack) outbox.holdBack(threadId);
      }
      if (isTakenBack) endAsAborted(thread);
      return isTakenBack;
    });
  }

  /** After the abort: a turn that ran has ended by now. True when one was open that did not run. */
  function endUnheard(threadId: ThreadId): boolean {
    const thread = records.getThread(threadId);
    if (thread === undefined || thread.archived || !isUnended(thread.lastTurn)) return false;
    // A new turn takes the note away.
    if (notes.count(threadId, "aborted") === 0) return false;
    endAsAborted(thread);
    return true;
  }

  return {
    cutOff,
    async stop(threadId, abort) {
      const isTakenBack = takeBack(threadId);
      stopping.add(threadId);
      try {
        await abort();
      } finally {
        stopping.delete(threadId);
      }
      if (endUnheard(threadId) || isTakenBack) wentQuiet(threadId);
    },
    isStopping: (threadId) => stopping.has(threadId),
    async recover(treeId) {
      for (const { id } of records.listThreads({ treeId })) {
        try {
          await recoverOne(id);
        } catch (err) {
          log.warn({ err, threadId: id }, "a cut turn was not resumed");
        }
      }
    },
  };
}
