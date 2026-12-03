/**
 * Tree workflow K6: after every projection change (and once at boot), roll up each HEAD-led
 * sub-head that `rollUpReady` says is ready. A roll-up settles the sub-head's own group, so a
 * parent sub-head whose children all passed rolls up on the next pass, up to the HEAD.
 *
 * `LifecycleService.serverRollUp` re-checks readiness and commits through `rollUpInTx`, which
 * leaves a completed row alone, so a duplicate pass changes nothing. A closed tree is skipped, and
 * so is a tree at its spend budget (K10).
 */
import type { Logger } from "pino";
import { budgetPausedOf, closedTreeOf, waitingTreeOf } from "../../views/views";
import type { ThreadProjection } from "../../views/projection";
import type { LifecycleService } from "../lifecycle-service";
import { rollUpReady } from "./server-roll-up";

export function watchRollUps({
  projection,
  lifecycle,
  log,
}: {
  projection: ThreadProjection;
  lifecycle: Pick<LifecycleService, "serverRollUp">;
  log: Logger;
}): { stop(): void; settled(): Promise<void> } {
  let stopped = false;
  let passQueued = false;
  let pass: Promise<void> = Promise.resolve();

  async function check(): Promise<void> {
    for (const thread of projection.threads()) {
      if (stopped) return;
      if (closedTreeOf(projection, thread) !== undefined) continue;
      // K10: a roll-up may run the area reviewer, a model call.
      if (budgetPausedOf(projection, thread) !== undefined) continue;
      if (waitingTreeOf(projection, thread) !== undefined) continue;
      if (!rollUpReady(projection, thread.id)) continue;
      try {
        const result = await lifecycle.serverRollUp({ threadId: thread.id });
        if (result.kind === "changed") log.info({ threadId: thread.id }, "server rolled up");
      } catch (err: unknown) {
        log.error({ err, threadId: thread.id }, "server roll-up failed");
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
    stop() {
      stopped = true;
      unsubscribe();
    },
    settled: () => pass,
  };
}
