/**
 * The user says a started child is done, with or without a report. It takes the path of a child
 * that reported and went quiet (`children/settle.ts`), with the user's word in place of the report.
 *
 * The user's word reaches the parent once the work landed or conflicts. A conflict keeps the child
 * open and counts as its report, so the child only resolves it and ends its turn. The project's
 * checks do not hold up the user's word; the parent is told that they did not run.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { CompleteRequest } from "@pi-canopy/shared/threads/thread-requests";
import { ApiRouteError } from "@/app/errors";
import { conflict, notFound } from "../cards/answer-card";
import type { SessionActivity } from "@/features/harness/port/harness";
import { isBlocked } from "../children/child-state";
import type { ChildScheduler } from "../children/scheduler";
import {
  applyLanding,
  landWork,
  type Child,
  isStarted,
  openBelow,
  type SettleDeps,
} from "../children/settle";
import type { ThreadRecord } from "../records/thread-records";
import { markedDoneText } from "../messages/node-texts";
import { sessionError } from "../messages/send-message";
import type { OwnsCheck } from "../owns/owns-check";
import type { NodeOutbox } from "../sessions/node-outbox";
import type { NodeSessions } from "../sessions/node-sessions";
import type { SummaryOf } from "./node-summary";

/** Whether canopy's records let the user complete a node. `done`: it is completed already. */
export type CompleteCheck =
  | { readonly kind: "ok"; readonly child: Child }
  | { readonly kind: "done" }
  | { readonly kind: "refused"; readonly error: ApiRouteError };

/** Shared by the route and the fork card's Complete button. The session is `busyRefusal`'s. */
export function checkComplete(
  { records, outbox }: Pick<SettleDeps, "records"> & { outbox: Pick<NodeOutbox, "isPending"> },
  threadId: ThreadId,
): CompleteCheck {
  const refused = (error: ApiRouteError): CompleteCheck => ({ kind: "refused", error });
  const thread = records.getThread(threadId);
  if (thread === undefined) return refused(notFound(`No thread ${threadId}`));
  if (thread.parentId === null) {
    return refused(conflict("This node is the head of its tree. Close the tree instead."));
  }
  if (thread.lifecycle === "completed") return { kind: "done" };
  if (records.getTree(thread.treeId)?.closed !== null) {
    return refused(conflict("This tree is closed. Reopen it first."));
  }
  if (thread.lifecycle === "dropped") {
    return refused(conflict("This node was dropped. Reopen it first."));
  }
  if (!isStarted(thread)) {
    return refused(conflict("This node has not started yet. Drop it instead."));
  }
  const below = openBelow(records, thread).map(({ title }) => `"${title}"`);
  if (below.length > 0) {
    return refused(conflict(`Nodes below this one are still open: ${below.join(", ")}.`));
  }
  if (outbox.isPending(threadId)) {
    return refused(conflict("A message to this node is on its way. Wait until its turn ends."));
  }
  return { kind: "ok", child: thread };
}

/** Why a node whose session does this cannot be completed now; undefined when it can. */
export function busyRefusal(activity: SessionActivity): ApiRouteError | undefined {
  switch (activity.kind) {
    case "idle":
      return undefined;
    case "running":
      return conflict("This node's turn is still running. Stop it first, or wait until it ends.");
    case "compacting":
      return conflict("This node's conversation is being compacted. Stop that first, or wait.");
    case "background":
      return conflict("This node's background work is still running. Stop it first, or wait.");
    default: {
      const _exhaustive: never = activity;
      return _exhaustive;
    }
  }
}

export type CompleteNode = (threadId: ThreadId, request: CompleteRequest) => Promise<void>;

export function createCompleteNode(
  deps: SettleDeps & {
    readonly sessions: Pick<NodeSessions, "awaitsCommand" | "ensureSession" | "isQuiet">;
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
    const check = checkComplete({ records, outbox }, threadId);
    if (check.kind === "refused") throw check.error;
    return check.kind === "ok" ? check.child : undefined;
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
    const refusal = busyRefusal(activity.value);
    if (refusal !== undefined) throw refusal;
  }

  /** What the parent gets. Undefined when the node's own report went there already. */
  async function wordFor(child: Child, summary: string | undefined): Promise<string | undefined> {
    if (summary !== undefined) return summary;
    // Its parent only knows that it is blocked.
    if (isBlocked(child)) return child.report ?? undefined;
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
    const landed = await landWork(deps, before, { isCurrent: () => true, runsChecks: false });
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
        // What an older report did not check is not about these words.
        const patch = { reportedAt: now(), reportResult: "done", notChecked: [] } as const;
        records.updateThread({ id: threadId, patch });
      } else if (isBlocked(child)) {
        records.updateThread({ id: threadId, patch: { reportResult: "done" } });
      }
      if (word !== undefined) {
        records.updateThread({ id: threadId, patch: { report: word } });
        outbox.post({
          key: `complete:${threadId}:${requestId}`,
          threadId: child.parentId,
          text: markedDoneText(child, word),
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
    // Refused already: its checks go on.
    if (completable(threadId) === undefined) return;
    const treeId = records.getThread(threadId)?.treeId;
    // They hold the lock below for minutes, and the user's word needs none.
    const resumeChecks = landing.pauseChecks(threadId);
    try {
      await scheduler.alone(threadId, () => complete(threadId, request));
    } finally {
      resumeChecks();
      if (treeId !== undefined) scheduler.kick(treeId);
    }
  };
}
