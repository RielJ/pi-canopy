/**
 * A build or lead child that goes quiet without a report would hold its place in the wave forever.
 * Canopy reminds it once, and tells its parent once when it goes quiet again. A discuss child whose
 * turn finished, and one whose turn the user stopped, may be waiting for the user, so neither is
 * reminded. A discuss child that was cut off in its turn waits for nobody, so it is. Nor is a user's
 * fork or side quest: nobody waits for its report. One that waits for a command it left running is
 * not silent yet: the end of that command starts its next turn.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import { canopyNote, nodeName } from "../messages/node-texts";
import type { NodeSessions } from "../sessions/node-sessions";
import { isAwaited } from "./child-state";
import { type Child, type SettleDeps, type Settled, unheldChild } from "./settle";

/** A command that runs longer, like a dev server, does not excuse a missing report. */
export const COMMAND_WAIT_MS = 60 * 60_000;

const wasCut = ({ lastTurn }: Child): boolean =>
  lastTurn?.state.kind === "failed" && lastTurn.state.cut !== undefined;

export async function remindWhenQuiet(
  deps: Pick<SettleDeps, "records" | "outbox" | "notes" | "waits"> & {
    readonly sessions: Pick<NodeSessions, "commandAges" | "isQuiet">;
    /** Asks again after `ms`. */
    readonly askAgain: (threadId: ThreadId, ms: number) => void;
  },
  threadId: ThreadId,
): Promise<Settled> {
  const { records, sessions, notes } = deps;
  /** The child when it should have reported and canopy has not yet told its parent so. */
  const silent = (): Child | undefined => {
    const child = unheldChild(deps, threadId);
    if (child === undefined || child.reportedAt !== null) return undefined;
    if (child.role === "discuss" && !wasCut(child)) return undefined;
    if (!isAwaited(child) || child.archived) return undefined;
    // Without a session its brief has not reached it.
    if (child.sessionId === null || notes.count(threadId, "aborted") > 0) return undefined;
    return notes.count(threadId, "silence_told") > 0 ? undefined : child;
  };
  const before = silent();
  if (before === undefined || !(await sessions.isQuiet(threadId))) return "open";
  const waitMs = COMMAND_WAIT_MS - Math.min(...(await sessions.commandAges(threadId)));
  if (waitMs > 0) {
    deps.askAgain(threadId, waitMs);
    return "open";
  }

  return records.batch((): Settled => {
    // The records can change while the harness answers.
    const child = silent();
    if (child === undefined || child.messageCount !== before.messageCount) return "open";
    if (notes.count(threadId, "reminded") === 0) {
      notes.send({
        threadId,
        kind: "reminded",
        to: threadId,
        text: canopyNote(
          "Your turn ended without a report. If your brief is not done, finish it. Then " +
            "call `report`, with result `blocked` when you cannot go on: your parent waits for it.",
        ),
      });
      return "told";
    }
    notes.send({
      threadId,
      kind: "silence_told",
      to: child.parentId,
      text: canopyNote(
        `${nodeName(child)} stopped without a report, also after a reminder. ` +
          "It stays open, and what depends on it waits. Change its brief with update_node, or give " +
          "up on it with remove_node.",
      ),
    });
    return "told";
  });
}
