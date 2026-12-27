import type { FeatureView } from "@pi-canopy/shared/grow/grow";
import type { RootSummary } from "@/mocks/root-summary";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SetupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { inProject, renderApp } from "../render-app";

// The graph page reads media queries and observes its size; jsdom has neither, and no `Worker`.
class StubResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
class StubWorker {
  postMessage() {}
  addEventListener() {}
  removeEventListener() {}
  terminate() {}
}
beforeAll(() => {
  vi.stubGlobal("ResizeObserver", StubResizeObserver);
  vi.stubGlobal("Worker", StubWorker);
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
  // Radix Select uses pointer capture, which jsdom lacks.
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.releasePointerCapture = () => {};
});
afterAll(() => vi.unstubAllGlobals());

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

const NOW = Date.now();

function featureRoot(id: string, title: string, feature: Partial<FeatureView>): RootSummary {
  return {
    id,
    title,
    repo: { path: "/code/app", baseBranch: `canopy/feat-${id}`, baseSha: "abc1234" },
    baseShortSha: "abc1234",
    createdAt: NOW,
    lastActivityAt: NOW,
    threadCount: 2,
    statusCounts: {},
    feature: {
      of: "driver",
      branch: `canopy/feat-${id}`,
      mergeState: "none",
      lead: "head",
      progress: { done: 1, total: 1, needsYou: 0 },
      ...feature,
    },
  };
}

const LIVE = featureRoot("live", "Dark mode", {});
const MERGED = featureRoot("shipped", "Paging older entries", {
  mergeState: "merged",
  cleanup: "done",
});

/** Closed as done after its merge: the server then sends no feature. */
const CLOSED: RootSummary = {
  ...featureRoot("over", "Late input", {}),
  feature: undefined,
  closed: { rootId: "over", outcome: "done", reason: null, at: NOW },
};

async function pickerOptions(): Promise<string[]> {
  const trigger = await screen.findByRole("combobox", { name: "Root" });
  await userEvent.click(trigger);
  const options = await screen.findAllByRole("option");
  return options.map((o) => o.textContent ?? "");
}

describe("Merged features are put away on the Graph", () => {
  it("leaves a merged feature out of All roots and the root picker", async () => {
    server = renderApp({
      path: inProject("/"),
      api: { signedIn: true, roots: [LIVE, MERGED] },
    }).server;
    const trigger = await screen.findByRole("combobox", { name: "Root" });
    await waitFor(() => expect(trigger).toHaveTextContent("All roots (1)"));
    const options = await pickerOptions();
    expect(options.some((o) => o.startsWith("Dark mode"))).toBe(true);
    expect(options.some((o) => o.startsWith("Paging older entries"))).toBe(false);
  });

  it("leaves closed sessions out, and offers them when nothing else is there", async () => {
    server = renderApp({
      path: inProject("/"),
      api: { signedIn: true, roots: [CLOSED] },
    }).server;
    const trigger = await screen.findByRole("combobox", { name: "Root" });
    await waitFor(() => expect(trigger).toHaveTextContent("All roots (0)"));
    await userEvent.click(await screen.findByRole("button", { name: "Show finished sessions" }));
    await waitFor(() => expect(trigger).toHaveTextContent("All roots (1)"));
  });

  it("brings it back with Show finished sessions", async () => {
    server = renderApp({
      path: inProject("/?showMerged=true"),
      api: { signedIn: true, roots: [LIVE, MERGED] },
    }).server;
    const trigger = await screen.findByRole("combobox", { name: "Root" });
    await waitFor(() => expect(trigger).toHaveTextContent("All roots (2)"));
    const options = await pickerOptions();
    expect(options.some((o) => o.startsWith("Paging older entries"))).toBe(true);
  });
});
