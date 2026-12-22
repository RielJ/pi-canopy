/**
 * The user talks to a node: sends it a message, stops its turn, or starts a draft now.
 *
 * - A message to a draft starts it with its brief first. One to a done node makes it active again,
 *   so its new work lands and it reports again.
 * - A node that waits for an answer gets the message, and its question stays open.
 * - The text is not stored: when the node cannot be reached the request fails, and the web keeps it.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { SendMessageRequest } from "@pi-canopy/shared/threads/message-requests";
import type { UserPart } from "@pi-canopy/shared/transcript/transcript-parts";
import { ApiRouteError } from "@/app/errors";
import { RequestIdSchema } from "@/features/harness/port/ids";
import { badRequest, conflict, notFound } from "../cards/answer-card";
import type { ChildNotes } from "../children/child-notes";
import { reactivate } from "../children/reactivate";
import type { ChildScheduler } from "../children/scheduler";
import { openDeps, startChild } from "../children/start-ready";
import type { ThreadRecord, ThreadRecords } from "../records/thread-records";
import type { NodeOutbox } from "../sessions/node-outbox";
import type { NodeSessions, SessionFailure } from "../sessions/node-sessions";
import type { WorktreeCleanup } from "../worktrees/cleanup";

export interface NodeMessages {
  send(threadId: ThreadId, message: SendMessageRequest): Promise<void>;
  /** Stops the node's turn. Does nothing for an idle node. */
  abort(threadId: ThreadId): Promise<void>;
  /** Starts a draft, also when the wave is full. */
  start(threadId: ThreadId): void;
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
    default: {
      const _exhaustive: never = kind;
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
  outbox,
  sessions,
  scheduler,
  notes,
  cleanup,
}: {
  records: ThreadRecords;
  outbox: NodeOutbox;
  sessions: Pick<NodeSessions, "applySettings" | "stopRun">;
  scheduler: Pick<ChildScheduler, "kick" | "wentQuiet">;
  notes: Pick<ChildNotes, "clear">;
  cleanup: Pick<WorktreeCleanup, "whileIdle">;
}): NodeMessages {
  function threadOf(threadId: ThreadId): ThreadRecord {
    const thread = records.getThread(threadId);
    if (thread === undefined) throw notFound(`No thread ${threadId}`);
    return thread;
  }

  /** The thread when it can run. */
  function runnable(threadId: ThreadId): ThreadRecord {
    const thread = threadOf(threadId);
    if (records.getTree(thread.treeId)?.closed !== null) {
      throw conflict("This tree is closed. Reopen it first.");
    }
    if (thread.archived) throw conflict("This node is archived. Unarchive it first.");
    if (thread.lifecycle === "dropped") {
      throw conflict("This node was dropped. Send the message to its parent instead.");
    }
    return thread;
  }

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

  return {
    async send(threadId, message) {
      const { treeId, mode } = runnable(threadId);
      if (message.mode !== undefined && message.mode !== mode) {
        throw badRequest("Sending a message in another mode is not supported yet.");
      }
      await outbox.between(treeId, async () => {
        // Again: the node can change while other messages of its tree are on their way.
        const thread = runnable(threadId);
        const isDraft = thread.lifecycle === "draft";
        if (isDraft) {
          if (message.startAnyway !== true) refuseWaiting(thread);
          records.batch(() => startChild({ records, outbox }, thread));
        }
        const undo =
          thread.lifecycle === "completed"
            ? await reactivate({ records, notes, cleanup }, threadId)
            : undefined;
        let isTaken = false;
        try {
          if (undo !== undefined) {
            // They can have changed while it was done and its session was left alone.
            const applied = await sessions.applySettings(threadId);
            if (!applied.ok) throw sessionError(applied.error);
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
          isTaken = sent.value === "delivered";
        } finally {
          if (!isTaken) undo?.();
          // A settle that ran meanwhile left the node alone, and a short turn can be over already.
          scheduler.wentQuiet(threadId);
        }
      });
    },

    async abort(threadId) {
      threadOf(threadId);
      await sessions.stopRun(threadId);
    },

    start(threadId) {
      const thread = runnable(threadId);
      if (thread.lifecycle !== "draft") throw conflict("This node has already started.");
      refuseWaiting(thread);
      records.batch(() => startChild({ records, outbox }, thread));
      scheduler.kick(thread.treeId);
    },
  };
}
