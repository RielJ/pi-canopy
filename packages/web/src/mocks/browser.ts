import { setupWorker } from "msw/browser";
import { sampleData } from "./fixtures";
import { createMockApi } from "./handlers";

/**
 * Dev-only mock of the server API (`just mock`, which sets `VITE_MSW=1`). Starts signed in with sample data.
 * `/pair#ott=dev` also works, to try the pairing flow.
 */
export async function startMockWorker(): Promise<void> {
  const mock = createMockApi({
    signedIn: true,
    oneTimeTokens: ["dev"],
    latencyMs: 300,
    ...sampleData(Date.now()),
  });
  await setupWorker(...mock.handlers).start({ onUnhandledFrame: "bypass", quiet: true });
}
