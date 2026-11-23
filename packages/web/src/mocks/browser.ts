import { setupWorker } from "msw/browser";
import { sampleData } from "./fixtures";
import { createMockApi } from "./handlers";

/**
 * Dev-only mock of the server API (`VITE_MSW=1 npm run dev`). Starts signed in with sample data;
 * a sent message gets a canned reply streamed over `/ws`.
 * `/pair#ott=dev` also works, to try the pairing flow.
 */
export async function startMockWorker(): Promise<void> {
  const mock = createMockApi({
    signedIn: true,
    oneTimeTokens: ["dev"],
    latencyMs: 300,
    fakeReplies: { stepMs: 60 },
    ...sampleData(Date.now()),
  });
  await setupWorker(...mock.handlers).start({ onUnhandledFrame: "bypass", quiet: true });
}
