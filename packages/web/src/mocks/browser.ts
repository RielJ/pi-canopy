import { setupWorker } from "msw/browser";
import { activityTranscripts } from "./activity-mock";
import { askUserTranscripts } from "./ask-user-mock";
import { backgroundRunsScenario } from "./background-runs-scenario";
import { DEMO_ENTRY_PATH, kakemonoDemo } from "./demo-data";
import { seedFeatureRoots } from "./feature-roots-mock";
import { fileHandlers } from "./file-handlers";
import { fileLinkTranscripts } from "./file-link-transcripts";
import { mockScenarios, sampleData, withTaskScenario } from "./fixtures";
import { createMockApi, type MockApiOptions } from "./handlers";
import { seedImprove } from "./improve-mock";
import { outsideReadTranscripts } from "./outside-read-mock";
import { improvePlanTranscript, planTranscripts } from "./plan-transcripts";
import { polyglotRoot } from "./polyglot-mock";
import { reloadIfUncontrolled, removeStaleMockWorkers } from "./worker-guard";
import { worstCase } from "./worst-case";

function devMockOptions(now: number): MockApiOptions {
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
  const bgRuns = new URLSearchParams(window.location.search).has("bg-runs")
    ? backgroundRunsScenario(now)
    : undefined;
  if (bgRuns !== undefined) Object.assign(data.threadViews, bgRuns.threadViews);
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
  return {
    ...data,
    threadPlans: plans.threadPlans,
    improve,
    backgroundRuns: bgRuns?.backgroundRuns,
    memberFiles: bgRuns?.memberFiles,
  };
}

/**
 * Dev mock (`just mock`) serves broad component fixtures and query-string scenarios. The public
 * demo (`just demo-build`) instead serves one deterministic Kakemono journey with simulated model
 * responses; neither mode calls a provider.
 */
export async function startMockWorker(): Promise<void> {
  const now = Date.now();
  const isDemo = import.meta.env.MODE === "demo";
  // BASE_URL is `/demo/` in the demo build; the bare `/demo` also counts as its home.
  const base = import.meta.env.BASE_URL.replace(/\/$/, "");
  if (isDemo && (window.location.pathname === `${base}/` || window.location.pathname === base)) {
    window.history.replaceState(null, "", `${base}${DEMO_ENTRY_PATH}`);
  }
  const scenario = isDemo ? kakemonoDemo(now) : devMockOptions(now);
  const mock = createMockApi({
    signedIn: true,
    oneTimeTokens: ["dev"],
    managedInstalls: true,
    latencyMs: 300,
    fakeReplies: { stepMs: 60 },
    // Long enough to see a build's queued bubble (W7.2) before it starts.
    buildQueueMs: 8_000,
    ...scenario,
  });
  // The worker is emitted next to index.html, so it lives under the base path too.
  const workerPath = `${import.meta.env.BASE_URL}mockServiceWorker.js`;
  const workerURL = new URL(workerPath, window.location.origin).href;
  await removeStaleMockWorkers(workerURL);
  await setupWorker(...mock.handlers, ...fileHandlers()).start({
    serviceWorker: { url: workerPath },
    onUnhandledFrame: "bypass",
    quiet: true,
  });
  reloadIfUncontrolled(workerURL);
}
