/**
 * The user says a started child is done, with or without a report. It takes the path of a child
 * that reported and went quiet (`children/settle.ts`), with the user's word in place of the report.
 *
 * The user's word reaches the parent once the work landed or conflicts. A conflict keeps the child
 * open and counts as its report, so the child only resolves it and ends its turn.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { CompleteRequest } from "@pi-canopy/shared/threads/thread-requests";
import { ApiRouteError } from "@/app/errors";
import { conflict, notFound } from "../cards/answer-card";
import type { ChildScheduler } from "../children/scheduler";
import {
  applyLanding,
  type Child,
  isStarted,
  openBelow,
  type SettleDeps,
} from "../children/settle";
import type { ThreadRecord } from "../records/thread-records";
import { sessionError } from "../messages/send-message";
import type { OwnsCheck } from "../owns/owns-check";
import type { NodeSessions } from "../sessions/node-sessions";
import type { SummaryOf } from "./node-summary";

export type CompleteNode = (threadId: ThreadId, request: CompleteRequest) => Promise<void>;

export function createCompleteNode(
  deps: SettleDeps & {
    readonly sessions: Pick<NodeSessions, "ensureSession" | "isQuiet">;
    readonly owns: Pick<OwnsCheck, "check">;
    readonly scheduler: Pick<ChildScheduler, "alone" | "kick">;
    readonly summaryOf: SummaryOf;
    /** Ends what the node waits on, and passes on what it had to answer. Use inside a batch. */
    readonly endWaits: (ids: readonly ThreadId[]) => void;
    readonly now?: () => number;
  },
): CompleteNode {
  const { records, outbox, sessions, landing, owns, scheduler, summaryOf, endWaits } = deps;
  const { now = Date.now } = deps;

  /** The child when nothing in canopy's records holds it. Undefined: it is done already. */
  function completable(threadId: ThreadId): Child | undefined {
    const thread = records.getThread(threadId);
    if (thread === undefined) throw notFound(`No thread ${threadId}`);
    if (thread.parentId === null) {
      throw conflict("This node is the head of its tree. Close the tree instead.");
    }
    if (thread.lifecycle === "completed") return undefined;
    if (records.getTree(thread.treeId)?.closed !== null) {
      throw conflict("This tree is closed. Reopen it first.");
    }
    if (thread.lifecycle === "dropped") throw conflict("This node was dropped. Reopen it first.");
    if (!isStarted(thread)) throw conflict("This node has not started yet. Drop it instead.");
    const below = openBelow(records, thread).map(({ title }) => `"${title}"`);
    if (below.length > 0) {
      throw conflict(`Nodes below this one are still open: ${below.join(", ")}.`);
    }
    if (outbox.isPending(threadId)) {
      throw conflict("A message to this node is on its way. Wait until its turn ends.");
    }
    return thread;
  }

  async function refuseBusy({ id, sessionId }: ThreadRecord): Promise<void> {
    if (sessionId === null) return;
    const session = await sessions.ensureSession(id);
    if (!session.ok) throw sessionError(session.error);
    const activity = await session.value.harness.activity({ sessionId: session.value.sessionId });
    if (!activity.ok) {
      throw sessionError({
        kind: "session_gone",
        message: "The harness does not know this node's session.",
      });
    }
    if (activity.value.kind === "running") {
      throw conflict("This node's turn is still running. Stop it first, or wait until it ends.");
    }
    if (activity.value.kind === "compacting") {
      throw conflict("This node's conversation is being compacted. Stop that first, or wait.");
    }
    if (activity.value.kind === "background") {
      throw conflict("This node's background work is still running. Stop it first, or wait.");
    }
  }

  /** What the parent gets. Undefined when the node's own report went there already. */
  async function wordFor(child: Child, summary: string | undefined): Promise<string | undefined> {
    if (summary !== undefined) return summary;
    if (child.reportedAt !== null) return undefined;
    const found = await summaryOf(child.id);
    if (!found.ok) throw sessionError(found.error);
    return found.value ?? "It wrote no summary.";
  }

  async function complete(
    threadId: ThreadId,
    { requestId, summary }: CompleteRequest,
  ): Promise<void> {
    const before = completable(threadId);
    if (before === undefined) return;
    await refuseBusy(before);
    const word = await wordFor(before, summary);
    // Before its work lands: after that its commits are on the branch above it too.
    await owns.check(threadId);
    const landed = await landing.land(before);
    if (landed.kind === "failed") {
      throw new ApiRouteError({
        status: 500,
        code: "internal",
        message: `This node stays open: git failed while its work landed. ${landed.message}`,
      });
    }
    await refuseBusy(before);
    records.batch(() => {
      const child = completable(threadId);
      if (
        child === undefined ||
        child.parentId !== before.parentId ||
        child.messageCount !== before.messageCount
      ) {
        throw conflict("This node changed while its work landed. Try again.");
      }
      if (child.reportedAt === null) {
        records.updateThread({ id: threadId, patch: { reportedAt: now() } });
      }
      if (word !== undefined) {
        outbox.post({
          key: `complete:${threadId}:${requestId}`,
          threadId: child.parentId,
          text: `[canopy] The user marked "${child.title}" (${threadId}) as done.\n\n${word}`,
        });
      }
      if (applyLanding(deps, child, landed) === "done") endWaits([threadId]);
    });
    if (landed.kind === "conflict") {
      throw new ApiRouteError({
        status: 409,
        code: "conflict",
        message:
          "This node stays open: its work conflicts with the branch it lands on, in " +
          `${landed.files.join(", ")}. It is told to resolve that, and is done after.`,
        details: { files: [...landed.files] },
      });
    }
  }

  return async (threadId, request) => {
    const treeId = records.getThread(threadId)?.treeId;
    try {
      await scheduler.alone(threadId, () => complete(threadId, request));
    } finally {
      if (treeId !== undefined) scheduler.kick(treeId);
    }
  };
}
