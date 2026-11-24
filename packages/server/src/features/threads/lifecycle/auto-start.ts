/**
 * Auto-start (FR-12a) and Start (W11.2, `POST /threads/:id/start`).
 *
 * - A thread starts by sending its brief as its first message with the request id
 *   `autostart:<threadId>`. Start and the watcher both go through {@link AutoStart.start}, which
 *   runs one start per thread at a time; a later call with the same key adds nothing (Durable
 *   returns the existing submission for a repeated `requestId`; the build queue keeps a
 *   `BuildRequests` member per request id). So a click and the watcher never both send.
 * - The watcher runs after every projection change and once at boot. A dependency's change can make
 *   another thread Ready, so each pass looks at every thread with `autoStart`, not only the one that
 *   changed. A thread with `autoStart` that is Ready and has a brief is started.
 * - `autoStart` is cleared in a commit after the send is accepted. A crash between the two leaves an
 *   active thread with `autoStart`; the next pass clears it, because only a draft can start.
 *   Archiving clears it in the PATCH commit; a thread the user started by hand loses it here too.
 */
import type { Context } from "@earendil-works/chord/context";
import type { Harness } from "@earendil-works/pi-durable";
import type { ThreadMode } from "@pi-canopy/shared/threads/thread-fields";
import { threadAutoStart } from "@pi-canopy/shared/threads/thread-fields";
import type { Logger } from "pino";
import { ThreadDocs } from "../thread-docs";
import type { ProjectedThread, ThreadProjection } from "../views/projection";

/** The idempotency key shared by Start and auto-start. */
export function autoStartRequestId(threadId: string): string {
  return `autostart:${threadId}`;
}

export type StartResult =
  | { readonly kind: "accepted" }
  | { readonly kind: "not_found" }
  | { readonly kind: "conflict"; readonly message: string };

/** Sends the first message: a build thread enters the build queue, others start a discuss run. */
export type StartSend = (input: {
  readonly threadId: string;
  readonly mode: ThreadMode;
  readonly requestId: string;
  readonly text: string;
}) => Promise<StartResult | { readonly kind: "waiting_on_sibling"; readonly message: string }>;

export type AutoStart = {
  /** Send `threadId`'s brief as its first message if it is Ready. Idempotent. */
  start(threadId: string): Promise<StartResult>;
  /** Resolves when the passes started so far have finished (tests). */
  settled(): Promise<void>;
  stop(): void;
};

/** True when the thread should lose `autoStart` without starting: it is no longer a live draft. */
function staleAutoStart(thread: ProjectedThread): boolean {
  const doc = thread.doc;
  return doc.deletedAt !== undefined || doc.lifecycle !== "draft" || doc.archived;
}

export function createAutoStart({
  harness,
  projection,
  send,
  log,
  context,
}: {
  harness: Harness;
  projection: ThreadProjection;
  send: StartSend;
  log: Logger;
  context: Context;
}): AutoStart {
  const inFlight = new Map<string, Promise<StartResult>>();
  let stopped = false;
  let pass: Promise<void> = Promise.resolve();
  let passQueued = false;

  async function clearAutoStart(threadId: string): Promise<void> {
    const thread = projection.thread(threadId);
    if (thread === undefined || !threadAutoStart(thread.doc)) return;
    await harness.commit(async (tx) => {
      const row = await tx.doc(ThreadDocs, threadId, thread.doc);
      if (row.autoStart !== undefined) delete row.autoStart;
    }, context);
  }

  async function startOnce(threadId: string): Promise<StartResult> {
    await projection.ready();
    const thread = projection.thread(threadId);
    if (thread === undefined || thread.doc.deletedAt !== undefined) return { kind: "not_found" };
    if (projection.status(threadId)?.kind !== "ready") {
      return { kind: "conflict", message: "The thread is not Ready" };
    }
    const brief = thread.doc.brief?.trim() ?? "";
    if (brief === "") return { kind: "conflict", message: "The thread has no brief" };
    const sent = await send({
      threadId,
      mode: thread.doc.mode,
      requestId: autoStartRequestId(threadId),
      text: brief,
    });
    if (sent.kind === "waiting_on_sibling") return { kind: "conflict", message: sent.message };
    if (sent.kind !== "accepted") return sent;
    await clearAutoStart(threadId);
    log.info({ threadId }, "started the thread with its brief");
    return sent;
  }

  function start(threadId: string): Promise<StartResult> {
    const running = inFlight.get(threadId);
    if (running !== undefined) return running;
    const run = startOnce(threadId).finally(() => inFlight.delete(threadId));
    inFlight.set(threadId, run);
    return run;
  }

  async function check(): Promise<void> {
    for (const thread of projection.threads()) {
      if (stopped) return;
      if (!threadAutoStart(thread.doc) || inFlight.has(thread.id)) continue;
      try {
        if (staleAutoStart(thread)) {
          await clearAutoStart(thread.id);
        } else if (projection.status(thread.id)?.kind === "ready" && thread.doc.brief !== null) {
          const result = await start(thread.id);
          if (result.kind !== "accepted") {
            log.warn({ threadId: thread.id, result }, "auto-start did not send");
          }
        }
      } catch (err: unknown) {
        log.error({ err, threadId: thread.id }, "auto-start failed");
      }
    }
  }

  /** One pass at a time; changes during a pass queue one more pass, not one per change. */
  function schedule(): void {
    if (stopped || passQueued) return;
    passQueued = true;
    pass = pass.then(async () => {
      passQueued = false;
      await projection.ready();
      await check();
    });
  }

  const unsubscribe = projection.subscribe(() => schedule());
  schedule();

  return {
    start,
    async settled() {
      await pass;
      await Promise.all(inFlight.values());
    },
    stop() {
      stopped = true;
      unsubscribe();
    },
  };
}
