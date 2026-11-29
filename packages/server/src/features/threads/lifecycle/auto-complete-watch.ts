/**
 * Auto-complete (W10.3, spec §5 "Auto-complete branch when build succeeds"): when a branch's build
 * input settles answered and its effective `autoComplete` is on, start its completion turn.
 *
 * - Live: the commit observer sees each settled input whose `requestId` is the thread's latest
 *   build launch (`ThreadDoc.build.requestId`).
 * - Boot: every thread whose latest launch has no auto-complete mark is checked once, which covers
 *   a build that ended while the server was down. The check waits for the run state
 *   (`runtimeReady`): before it loads, a node parked on a question reads idle and would be nudged.
 *
 * Tree workflow K2: a Build node whose launch settled without `finish` first gets one nudge
 * (`stop-nudge.ts`); the completion turn follows only when the nudge's run ends without it.
 *
 * Both paths go through `LifecycleService.autoComplete`, which re-reads the row and the submission
 * in its commit and marks the launch, so a duplicate trigger changes nothing.
 */
import type { Harness } from "@earendil-works/pi-durable";
import type { Logger } from "pino";
import { threadRole } from "@pi-canopy/shared/threads/thread-role";
import type { LifecycleService } from "./lifecycle-service";
import type { ThreadProjection } from "../views/projection";
import { NUDGE_REQUEST_PREFIX, stopAction, waitsOnSomeone } from "./stop-nudge";

export function watchAutoComplete({
  harness,
  projection,
  lifecycle,
  enabled,
  log,
}: {
  harness: Pick<Harness, "observeCommits">;
  projection: ThreadProjection;
  lifecycle: Pick<LifecycleService, "autoComplete" | "stopNudge">;
  /** The thread's effective `autoComplete` setting. */
  enabled: (threadId: string) => boolean;
  log: Logger;
}): { stop(): void } {
  /**
   * After a stop of the thread's latest launch (or of its K2 nudge): the one nudge, or the
   * completion turn if the setting is on.
   */
  function check(threadId: string, requestId?: string): void {
    void (async () => {
      await projection.runtimeReady();
      const doc = projection.thread(threadId)?.doc;
      // K1b: a node `finish` made Done needs no completion turn.
      if (doc?.lifecycle !== "active") return;
      const launch = doc.build?.requestId;
      if (launch === undefined || doc.build?.autoCompletedFor === launch) return;
      if (
        requestId !== undefined &&
        requestId !== launch &&
        requestId !== `${NUDGE_REQUEST_PREFIX}${launch}`
      ) {
        return;
      }
      const role = threadRole(doc, (id) => projection.thread(id)?.doc);
      const action = stopAction({
        doc,
        role,
        waiting: waitsOnSomeone(projection.runtime(threadId)),
      });
      if (action === "wait") return;
      if (action === "nudge") {
        await lifecycle.stopNudge({ threadId });
        return;
      }
      if (!enabled(threadId)) return;
      await lifecycle.autoComplete({ threadId });
    })().catch((err: unknown) => {
      log.error({ err, threadId }, "could not auto-complete a branch");
    });
  }

  const observation = harness.observeCommits({
    advance: (publication) => {
      for (const change of publication.changes) {
        if (change.type !== "submission") continue;
        const value = change.value;
        if (value.type !== "input" || value.status !== "done" || value.requestId === undefined) {
          continue;
        }
        check(String(value.conversationId), value.requestId);
      }
    },
    end: (end) => {
      if (end.kind === "listener_error") {
        log.error({ err: end.error }, "auto-complete commit observer ended");
      }
    },
  });

  void (async () => {
    await projection.ready();
    for (const thread of projection.threads()) check(thread.id);
  })().catch((err: unknown) => log.error({ err }, "auto-complete could not read threads"));

  return { stop: () => observation.detach() };
}
