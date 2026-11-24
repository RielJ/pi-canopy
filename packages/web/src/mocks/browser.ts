import { setupWorker } from "msw/browser";
import { activityTranscripts } from "./activity-mock";
import { fileHandlers } from "./file-handlers";
import { fileLinkTranscripts } from "./file-link-transcripts";
import { planTranscripts } from "./plan-transcripts";
import { sampleData } from "./fixtures";
import { worstCase } from "./worst-case";
import { createMockApi } from "./handlers";
import { seedImprove } from "./improve-mock";

/**
 * Dev-only mock of the server API (`just mock`, which sets `VITE_MSW=1`). Starts signed in with
 * sample data; a sent message gets a canned reply streamed over `/ws`.
 * `/pair#ott=dev` also works, to try the pairing flow. Load any page with `?data=worst` to add the
 * worst-case root (`/r/worst-case`): 40 branches, long and non-Latin titles, long paths.
 * `?improve=empty` or `?improve=sample` sets up the Improve tab (W13).
 * `/t/t-old` shows activity grouping (FR-30a); `?activity=running` adds a run in flight.
 */
export async function startMockWorker(): Promise<void> {
  const now = Date.now();
  const data = sampleData(now);
  Object.assign(data.threadViews, fileLinkTranscripts());
  Object.assign(data.threadViews, activityTranscripts(window.location.search));
  const plans = planTranscripts();
  Object.assign(data.threadViews, plans.threadViews);
  if (new URLSearchParams(window.location.search).get("data") === "worst") {
    const worst = worstCase(now);
    data.roots.push(worst.root);
    data.threads.push(...worst.threads);
    Object.assign(data.threadViews, worst.threadViews);
    data.forkGroups.push(worst.group);
    Object.assign(data.summaries, worst.summaries);
  }
  const improveScenario = new URLSearchParams(window.location.search).get("improve");
  const improve =
    improveScenario === "empty" || improveScenario === "sample"
      ? seedImprove(data, improveScenario, now)
      : undefined;
  const mock = createMockApi({
    signedIn: true,
    oneTimeTokens: ["dev"],
    latencyMs: 300,
    fakeReplies: { stepMs: 60 },
    // Long enough to see a build's queued bubble (W7.2) before it starts.
    buildQueueMs: 8_000,
    ...data,
    threadPlans: plans.threadPlans,
    improve,
  });
  await setupWorker(...mock.handlers, ...fileHandlers()).start({
    onUnhandledFrame: "bypass",
    quiet: true,
  });
}
