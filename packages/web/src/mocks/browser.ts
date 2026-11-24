import { setMockBranchDetails } from "@/features/threads";
import { setupWorker } from "msw/browser";
import { sampleBranchDetails } from "./branch-details";
import { fileHandlers } from "./file-handlers";
import { fileLinkTranscripts } from "./file-link-transcripts";
import { sampleData } from "./fixtures";
import { worstCase } from "./worst-case";
import { createMockApi } from "./handlers";

/**
 * Dev-only mock of the server API (`just mock`, which sets `VITE_MSW=1`). Starts signed in with
 * sample data; a sent message gets a canned reply streamed over `/ws`.
 * `/pair#ott=dev` also works, to try the pairing flow. Load any page with `?data=worst` to add the
 * worst-case root (`/r/worst-case`): 40 branches, long and non-Latin titles, long paths.
 */
export async function startMockWorker(): Promise<void> {
  const now = Date.now();
  const data = sampleData(now);
  Object.assign(data.threadViews, fileLinkTranscripts());
  let branchDetails = sampleBranchDetails;
  if (new URLSearchParams(window.location.search).get("data") === "worst") {
    const worst = worstCase(now);
    data.roots.push(worst.root);
    data.threads.push(...worst.threads);
    Object.assign(data.threadViews, worst.threadViews);
    data.forkGroups.push(worst.group);
    branchDetails = { ...sampleBranchDetails, ...worst.branchDetails };
  }
  setMockBranchDetails(branchDetails);
  const mock = createMockApi({
    signedIn: true,
    oneTimeTokens: ["dev"],
    latencyMs: 300,
    fakeReplies: { stepMs: 60 },
    ...data,
  });
  await setupWorker(...mock.handlers, ...fileHandlers()).start({
    onUnhandledFrame: "bypass",
    quiet: true,
  });
}
