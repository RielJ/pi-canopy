import { setupWorker } from "msw/browser";
import { activityTranscripts } from "./activity-mock";
import { fileHandlers } from "./file-handlers";
import { fileLinkTranscripts } from "./file-link-transcripts";
import { askUserTranscripts } from "./ask-user-mock";
import { outsideReadTranscripts } from "./outside-read-mock";
import { improvePlanTranscript, planTranscripts } from "./plan-transcripts";
import { polyglotRoot } from "./polyglot-mock";
import { mockScenarios, sampleData, withTaskScenario } from "./fixtures";
import { worstCase } from "./worst-case";
import { createMockApi } from "./handlers";
import { seedFeatureRoots } from "./feature-roots-mock";
import { seedImprove } from "./improve-mock";
import { toDemoData } from "./demo-data";

/**
 * Dev-only mock of the server API (`just mock`, which sets `VITE_MSW=1`). Starts signed in with
 * sample data; a sent message gets a canned reply streamed over `/ws`.
 * `/pair#ott=dev` also works, to try the pairing flow. Load any page with `?data=worst` to add the
 * worst-case root (`/r/worst-case`): 40 branches, long and non-Latin titles, long paths. Add
 * `?outside-read` to turn `root-docs` into a chat with outside-read request cards, or `?ask-user`
 * for a chat whose agent asks questions with answer buttons.
 * The loop factory samples (the Improve tab, W13, and the feature roots) are on by default; see
 * {@link mockScenarios} for `?improve=empty`, `?improve=none`, `?feature=none` and `?tasks=none`.
 */
export async function startMockWorker(): Promise<void> {
  const now = Date.now();
  const scenarios = mockScenarios(window.location.search);
  const data = withTaskScenario(sampleData(now), scenarios.tasks);
  Object.assign(data.threadViews, fileLinkTranscripts());
  Object.assign(data.threadViews, activityTranscripts(window.location.search));
  if (new URLSearchParams(window.location.search).has("outside-read")) {
    Object.assign(data.threadViews, outsideReadTranscripts());
  }
  if (new URLSearchParams(window.location.search).has("ask-user")) {
    Object.assign(data.threadViews, askUserTranscripts());
  }
  // `/r/polyglot`: a chat that edits TypeScript, Python and Go, to judge syntax highlighting.
  const polyglot = polyglotRoot(now);
  data.roots.push(polyglot.root);
  data.threads.push(...polyglot.threads);
  Object.assign(data.threadViews, polyglot.threadViews);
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
  const improve =
    scenarios.improve === "none" ? undefined : seedImprove(data, scenarios.improve, now);
  if (scenarios.improve === "sample") {
    const improvePlan = improvePlanTranscript("improve-ask");
    Object.assign(data.threadViews, improvePlan.threadViews);
    Object.assign(plans.threadPlans, improvePlan.threadPlans);
  }
  // `featureRootsHandlers` still seeds by itself on an explicit `?feature=sample`.
  const featureSeedsItself =
    new URLSearchParams(window.location.search).get("feature") === "sample";
  if (scenarios.feature === "sample" && !featureSeedsItself) seedFeatureRoots(data, now);
  // The public demo (`just demo-build`) shows one deep tree instead of the dev-only roots.
  const seeded = import.meta.env.MODE === "demo" ? toDemoData(data, now) : data;
  const mock = createMockApi({
    signedIn: true,
    oneTimeTokens: ["dev"],
    managedInstalls: true,
    latencyMs: 300,
    fakeReplies: { stepMs: 60 },
    // Long enough to see a build's queued bubble (W7.2) before it starts.
    buildQueueMs: 8_000,
    ...seeded,
    threadPlans: plans.threadPlans,
    improve,
  });
  await setupWorker(...mock.handlers, ...fileHandlers()).start({
    onUnhandledFrame: "bypass",
    quiet: true,
  });
}
