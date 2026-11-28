/**
 * Starts the threads feature's background watches in one place: splits, side-quest briefs,
 * completion turns, auto-complete, and server roll-ups (K6). Returns one `stop()` for the feature's `close()`.
 */
import type { Context } from "@earendil-works/chord/context";
import type { Harness } from "@earendil-works/pi-durable";
import type { Logger } from "pino";
import { watchSideQuestBriefs } from "../forks/side-quest-briefs";
import { watchSplits } from "../forks/split";
import type { ThreadProjection } from "../views/projection";
import { watchAutoComplete } from "./auto-complete-watch";
import { watchCompletions } from "./completion-watch";
import { watchRollUps } from "./roll-up/roll-up-watcher";
import type { LifecycleService } from "./lifecycle-service";

type SplitWatchInput = Parameters<typeof watchSplits>[0];

type ThreadWatchesInput = {
  readonly harness: Harness;
  readonly projection: ThreadProjection;
  readonly lifecycle: Pick<
    LifecycleService,
    "autoComplete" | "stopNudge" | "failCompletion" | "serverRollUp"
  >;
  /** The splitter extension, its `split_threads` tool, and `config.json` `splitterModel`. */
  readonly splitter: Pick<SplitWatchInput, "extension" | "tool" | "splitterModel">;
  /** The thread's effective `autoComplete` setting. */
  readonly autoCompleteEnabled: (threadId: string) => boolean;
  readonly log: Logger;
  readonly context: Context;
};

export function startThreadWatches(input: ThreadWatchesInput): { stop(): void } {
  const { harness, projection, lifecycle, splitter, autoCompleteEnabled, log, context } = input;
  const splitWatch = watchSplits({ harness, projection, ...splitter, log, context });
  const briefWatch = watchSideQuestBriefs({ harness, projection, log, context });
  const completionWatch = watchCompletions({
    harness,
    lifecycle,
    ready: () => projection.ready(),
    log,
    context,
  });
  const autoCompleteWatch = watchAutoComplete({
    harness,
    projection,
    lifecycle,
    enabled: autoCompleteEnabled,
    log,
  });
  const rollUpWatch = watchRollUps({ projection, lifecycle, log });
  return {
    stop() {
      rollUpWatch.stop();
      completionWatch.stop();
      autoCompleteWatch.stop();
      briefWatch.stop();
      splitWatch.stop();
    },
  };
}
