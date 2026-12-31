/**
 * The user talks to a node: sends it a message, stops its turn, starts a draft now, compacts its
 * session, or runs its last turn again.
 *
 * - A message to a draft starts it with its brief first. One to a done node, or a retry of
 *   its turn, makes it active again, so its new work lands and it reports again.
 * - A message in build mode moves a discuss node into a worktree of its own first
 *   (`editing/start-editing.ts`); it gets the message there. When the move fails, nothing is sent.
 * - A node that waits for an answer gets the message, and its question stays open.
 * - The text is not stored: when the node cannot be reached the request fails, and the web keeps it.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { SendMessageRequest } from "@pi-canopy/shared/threads/message-requests";
import type { SessionCommand } from "@pi-canopy/shared/threads/commands/session-commands";
import type { UserPart } from "@pi-canopy/shared/transcript/transcript-parts";
import { ApiRouteError, unsupported } from "@/app/errors";
import type { CompactFailure, RetryFailure } from "@/features/harness/port/capabilities";
import { RequestIdSchema } from "@/features/harness/port/ids";
import type { HarnessRegistry } from "@/features/harness/registry/registry";
import { badRequest, conflict, notFound } from "../cards/answer-card";
import type { ChildNotes } from "../children/child-notes";
import { reactivate } from "../children/reactivate";
import type { ChildScheduler } from "../children/scheduler";
import { openDeps, startChild } from "../children/start-ready";
import { moveError } from "../editing/move-error";
import type { Editing } from "../editing/start-editing";
import type { ThreadRecord, ThreadRecords } from "../records/thread-records";
import { type NodeOutbox, resumeRequestId } from "../sessions/node-outbox";
import type { NodeSessions, SessionFailure } from "../sessions/node-sessions";
import type { WorktreeCleanup } from "../worktrees/cleanup";
import { canopyNote } from "./node-texts";
import { runnable, threadOf } from "./runnable";
import type { SentMessages } from "./sent-messages";

const RETRY_TEXT =
  "Your last turn stopped with an error, and the user asked you to try again. Go on where you " +
  "were: the last message before the error still stands. A command that was running may have " +
  "stopped halfway: check what it did before you run it again.";

export interface NodeMessages {
  send(threadId: ThreadId, message: SendMessageRequest): Promise<void>;
  /** Stops the node's turn. Does nothing for an idle node. */
  abort(threadId: ThreadId): Promise<void>;
  /** Starts a draft, also when the wave is full. `onStarted` runs in the transaction that does it. */
  start(threadId: ThreadId, onStarted: () => void): void;
  /** Resolves once the session's summary is saved. A repeat of `requestId` compacts nothing. */
  compact(
    threadId: ThreadId,
    request: { readonly requestId: string; readonly instructions?: string | undefined },
  ): Promise<void>;
  /** The slash commands of the node's session. A draft has none yet. */
  commands(threadId: ThreadId): Promise<readonly SessionCommand[]>;
  /** Runs the node's last turn again. */
  retry(threadId: ThreadId, requestId: string): Promise<void>;
}

/** What a failed session means for the request. */
export function sessionError({ kind, message }: SessionFailure): ApiRouteError {
  switch (kind) {
    case "no_thread":
      return notFound(message);
    case "harness_unavailable":
      return new ApiRouteError({ status: 503, code: kind, message });
    case "session_gone":
    case "worktree_failed":
      return new ApiRouteError({ status: 500, code: "internal", message });
    case "settings_refused":
      return conflict(message);
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}

function turnError(failure: CompactFailure | RetryFailure): ApiRouteError {
  switch (failure.kind) {
    case "busy":
      return conflict("This node is still running. Stop it first, or wait until its turn ends.");
    case "unknown_session":
      return sessionError({
        kind: "session_gone",
        message: "The harness does not know this node's session.",
      });
    case "compact_failed":
      return conflict(failure.reason);
    case "nothing_to_retry":
      return conflict("This node has no turn to run again.");
    default: {
      const _exhaustive: never = failure;
      return _exhaustive;
    }
  }
}

function messageParts({ text, images = [] }: SendMessageRequest): UserPart[] {
  return [
    ...(text.length === 0 ? [] : [{ type: "text" as const, markdown: text }]),
    ...images.map(({ mimeType, data }) => ({ type: "image" as const, mimeType, data })),
  ];
}

export function createNodeMessages({
  records,
  registry,
  outbox,
  sessions,
  scheduler,
  notes,
  editing,
  cleanup,
  sent,
}: {
  records: ThreadRecords;
  registry: Pick<HarnessRegistry, "capabilities">;
  outbox: NodeOutbox;
  sessions: Pick<NodeSessions, "ensureSession" | "sessionForTurn" | "stopRun" | "whileWaking">;
  scheduler: Pick<ChildScheduler, "kick" | "wentQuiet">;
  notes: Pick<ChildNotes, "clear">;
  editing: Pick<Editing, "moveNow">;
  cleanup: Pick<WorktreeCleanup, "whileIdle">;
  sent: Pick<SentMessages, "record" | "forget">;
}): NodeMessages {
  function refuseWaiting(thread: ThreadRecord): void {
    const waitsFor = openDeps(thread, records);
    if (waitsFor.length === 0) return;
    const titles = waitsFor.map(({ title }) => `"${title}"`).join(", ");
    throw new ApiRouteError({
      status: 409,
      code: "waiting_on_sibling",
      message: `This node waits for ${titles}.`,
    });
  }

  /** The node when its harness can do this and it has a session to do it on. */
  function withSession(threadId: ThreadId, capability: "compact" | "retry"): ThreadRecord {
    const thread = runnable(records, threadId);
    const harness = records.getTree(thread.treeId)?.harness ?? "";
    const flags = registry.capabilities(harness);
    const flag = flags.ok ? flags.value[capability] : undefined;
    if (flag !== undefined && !flag.on) throw unsupported({ capability, message: flag.reason });
    if (thread.sessionId === null) throw conflict("This node has not started yet.");
    return thread;
  }

  /** Runs `work`, which says whether the node got new work. A done node is active for it. */
  async function awake(thread: ThreadRecord, work: () => Promise<boolean>): Promise<void> {
    const { id } = thread;
    const undo =
      thread.lifecycle === "completed"
        ? await reactivate({ records, notes, cleanup }, id)
        : undefined;
    let isTaken = false;
    try {
      isTaken = await work();
    } finally {
      if (!isTaken) undo?.();
      // A settle that ran meanwhile left the node alone, and a short turn can be over already.
      scheduler.wentQuiet(id);
    }
  }

  return {
    async send(threadId, message) {
      const { treeId } = runnable(records, threadId);
      await outbox.between(treeId, async () => {
        // Again: the node can change while other messages of its tree are on their way.
        const thread = runnable(records, threadId);
        if (message.mode === "discuss" && thread.mode === "build") {
          throw badRequest("This node builds. No harness has a read-only turn to discuss in.");
        }
        const isToBuild = message.mode === "build" && thread.mode === "discuss";
        const isDraft = thread.lifecycle === "draft";
        if (isDraft) {
          if (message.startAnyway !== true) refuseWaiting(thread);
          records.batch(() => {
            if (isToBuild) {
              // It has no session to move: its first one starts in its own worktree.
              const role = thread.role === "lead" ? {} : { role: "build" as const };
              records.updateThread({ id: threadId, patch: { mode: "build", ...role } });
            }
            startChild({ records, outbox }, thread);
          });
        }
        await awake(thread, async () => {
          if (isToBuild && !isDraft) {
            const moved = await editing.moveNow(threadId);
            if (!moved.ok) throw moveError(moved.error);
          }
          const sent = await outbox.deliver(threadId, {
            requestId: RequestIdSchema.parse(message.requestId),
            parts: messageParts(message),
            // The brief of a node that just started must not be cut off by the message after it.
            whenBusy: isDraft ? "steer" : (message.whenBusy ?? "steer"),
          });
          if (!sent.ok) throw sessionError(sent.error);
          if (sent.value === "dropped") {
            throw conflict("This node was removed before it got the message.");
          }
          return sent.value === "delivered";
        });
      });
    },

    async abort(threadId) {
      threadOf(records, threadId);
      await sessions.stopRun(threadId);
    },

    start(threadId, onStarted) {
      const thread = runnable(records, threadId);
      if (thread.lifecycle !== "draft") throw conflict("This node has already started.");
      refuseWaiting(thread);
      records.batch(() => {
        startChild({ records, outbox }, thread);
        onStarted();
      });
      scheduler.kick(thread.treeId);
    },

    async compact(threadId, { requestId, instructions }) {
      withSession(threadId, "compact");
      // Not in `between`: a summary takes long, and would hold up the messages of the whole tree.
      // Cleanup waits, because the session of a done node gets its folder back for this.
      await cleanup.whileIdle([threadId], async () => {
        const session = await sessions.ensureSession(threadId);
        if (!session.ok) throw sessionError(session.error);
        const { sessionId, harness } = session.value;
        const { compact } = harness.capabilities;
        if (!compact.on) throw unsupported({ capability: "compact", message: compact.reason });
        const done = await compact.compact({
          sessionId,
          requestId: RequestIdSchema.parse(requestId),
          ...(instructions === undefined ? {} : { instructions }),
        });
        if (!done.ok) throw turnError(done.error);
      });
    },

    async commands(threadId) {
      if (runnable(records, threadId).sessionId === null) return [];
      // Cleanup waits, like for a summary: the session can need its folder.
      return cleanup.whileIdle([threadId], async () => {
        const session = await sessions.ensureSession(threadId);
        if (!session.ok) throw sessionError(session.error);
        const { sessionId, harness } = session.value;
        const listed = await sessions.whileWaking(threadId, () => harness.commands({ sessionId }));
        if (!listed.ok) throw turnError(listed.error);
        return listed.value;
      });
    },

    async retry(threadId, requestId) {
      const { treeId } = withSession(threadId, "retry");
      await outbox.between(treeId, () =>
        awake(withSession(threadId, "retry"), async () => {
          const session = await sessions.sessionForTurn(threadId);
          if (!session.ok) throw sessionError(session.error);
          const { sessionId, harness } = session.value;
          const { retry } = harness.capabilities;
          if (!retry.on) throw unsupported({ capability: "retry", message: retry.reason });
          const id = resumeRequestId(requestId);
          const prompt = canopyNote(RETRY_TEXT);
          // Before the call, like a delivery: the message's event can come while it still runs.
          sent.record({
            threadId,
            requestId: id,
            parts: [{ type: "text", markdown: prompt }],
            lead: undefined,
            isCanopy: true,
            joined: [],
          });
          const run = await sessions.whileWaking(threadId, () =>
            retry.retry({ sessionId, requestId: id, prompt }),
          );
          if (!run.ok) {
            sent.forget({ threadId, requestId: id });
            throw turnError(run.error);
          }
          return true;
        }),
      );
    },
  };
}
