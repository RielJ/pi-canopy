/**
 * Fails a completion turn that ended without `write_summary` (§12.3). A completion input settling
 * (`done`, or `unanswered` after an error or abort) while its `canopy.completions` entry is still
 * active means the model answered without storing a summary; `write_summary` removes the entry in
 * its own commit, before the input settles.
 *
 * - Live: the commit observer sees each settled input (`submission` change,
 *   `pi-durable/dist/types.d.ts:871`); one whose request is still the thread's active completion
 *   (a snapshot read) is failed.
 * - Boot: every active entry is checked once, which covers a turn that ended while the server was
 *   down or between a settle and its failure commit.
 *
 * Both paths go through `failCompletionInTx`, which re-reads the entry and the submission in its
 * commit, so a duplicate or stale trigger changes nothing.
 */
import type { Context } from "@earendil-works/chord/context";
import type { Harness, SubmissionRecord } from "@earendil-works/pi-durable";
import type { Logger } from "pino";
import type { LifecycleService } from "./lifecycle-service";
import { Completions } from "../thread-docs";

/** The settled completion candidate in a submission change, or undefined. */
function settledInput(
  value: SubmissionRecord,
): { readonly threadId: string; readonly requestId: string } | undefined {
  if (value.type !== "input" || value.requestId === undefined) return undefined;
  if (value.status !== "done" && value.status !== "unanswered") return undefined;
  return { threadId: String(value.conversationId), requestId: value.requestId };
}

export function watchCompletions({
  harness,
  lifecycle,
  ready,
  log,
  context,
}: {
  harness: Harness;
  lifecycle: Pick<LifecycleService, "failCompletion">;
  /** Resolves once the thread projection knows every thread. */
  ready: () => Promise<void>;
  log: Logger;
  context: Context;
}): { stop(): void } {
  /** Fail the turn if it is still active; the snapshot read skips the commit for other inputs. */
  function fail(threadId: string, requestId: string): void {
    void (async () => {
      await ready();
      const doc = await harness.snapshot(Completions, context);
      if (doc?.active[threadId] !== requestId) return;
      await lifecycle.failCompletion({ threadId, requestId });
    })().catch((err: unknown) => {
      log.error({ err, threadId, requestId }, "could not fail a completion turn");
    });
  }

  const observation = harness.observeCommits({
    advance: (publication) => {
      for (const change of publication.changes) {
        if (change.type !== "submission") continue;
        const settled = settledInput(change.value);
        if (settled === undefined) continue;
        fail(settled.threadId, settled.requestId);
      }
    },
    end: (end) => {
      if (end.kind === "listener_error") {
        log.error({ err: end.error }, "completion watch commit observer ended");
      }
    },
  });

  void (async () => {
    await ready();
    const doc = await harness.snapshot(Completions, context);
    for (const [threadId, requestId] of Object.entries(doc?.active ?? {})) {
      fail(threadId, requestId);
    }
  })().catch((err: unknown) => log.error({ err }, "completion watch could not read completions"));

  return { stop: () => observation.detach() };
}
