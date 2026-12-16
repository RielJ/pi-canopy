import { improveMockState, improveRootSummary, improveThread } from "@/mocks/improve-mock";
import { MOCK_PROJECT_ID } from "@/mocks/projects-mock";
import type { RootSummary } from "@pi-canopy/shared/api/views";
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
const IMPROVE = improveRootSummary(MOCK_PROJECT_ID, NOW);
const FEATURE: RootSummary = {
  id: "feat-root",
  title: "Dark mode",
  repo: { path: "/code/app", baseBranch: "main", baseSha: "abc1234" },
  baseShortSha: "abc1234",
  createdAt: NOW,
  lastActivityAt: NOW,
  threadCount: 3,
  statusCounts: {},
};
const HEAD = improveThread({ id: IMPROVE.id, rootId: IMPROVE.id, title: "Improve" });

describe("The Improve root stays out of the Graph (FR-I2)", () => {
  it("leaves the Improve root out of the root picker", async () => {
    const app = renderApp({
      path: "/",
      api: { signedIn: true, improve: improveMockState(), roots: [IMPROVE, FEATURE] },
    });
    server = app.server;

    const trigger = await screen.findByRole("combobox", { name: "Root" });
    await waitFor(() => expect(trigger).toHaveTextContent("All roots (1)"));
    await userEvent.click(trigger);
    const options = await screen.findAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual(["All roots (1)", "Dark mode3, 3 threads"]);
  });

  it("sends /r/<improveRootId>/t/<driverId> to the driver's Improve chat", async () => {
    const driver = improveThread({ id: "drv-1", rootId: IMPROVE.id, title: "Speed up sync" });
    const app = renderApp({
      path: `/r/${IMPROVE.id}/t/drv-1`,
      api: {
        signedIn: true,
        improve: improveMockState(),
        roots: [IMPROVE, FEATURE],
        threads: [HEAD, driver],
      },
    });
    server = app.server;
    await waitFor(() =>
      expect(app.router.state.location.pathname).toBe(inProject("/improve/t/drv-1")),
    );
  });

  it("sends /r/<improveRootId> to the Improve page", async () => {
    const app = renderApp({
      path: `/r/${IMPROVE.id}`,
      api: { signedIn: true, improve: improveMockState(), roots: [IMPROVE, FEATURE] },
    });
    server = app.server;
    await waitFor(() => expect(app.router.state.location.pathname).toBe(inProject("/improve")));
  });

  it("opens an ordinary root's graph where it is", async () => {
    const app = renderApp({
      path: `/r/${FEATURE.id}`,
      api: { signedIn: true, improve: improveMockState(), roots: [IMPROVE, FEATURE] },
    });
    server = app.server;
    const trigger = await screen.findByRole("combobox", { name: "Root" });
    await waitFor(() => expect(trigger).toHaveTextContent("Dark mode"));
    expect(app.router.state.location.pathname).toBe(inProject(`/r/${FEATURE.id}`));
  });
});

describe("A driver's panel (FR-I2)", () => {
  // A wide screen, so the chat shows its Graph section.
  beforeAll(() => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("min-width"),
      media: query,
      addEventListener() {},
      removeEventListener() {},
    }));
  });
  function openDriver(driver: Parameters<typeof improveThread>[0]) {
    const app = renderApp({
      path: "/improve/t/drv-1",
      api: {
        signedIn: true,
        improve: improveMockState(),
        roots: [IMPROVE, FEATURE],
        threads: [HEAD, improveThread(driver)],
      },
    });
    server = app.server;
    return app;
  }

  it("says Not launched yet and lists no Ancestors, Siblings or Waits on", async () => {
    openDriver({
      id: "drv-1",
      rootId: IMPROVE.id,
      title: "Speed up sync",
      driver: { waves: 0, autoWake: true },
    });
    await userEvent.click(await screen.findByRole("tab", { name: "Lineage" }));
    expect(await screen.findByText("Not launched yet")).toBeInTheDocument();
    for (const name of ["Ancestors", "Siblings", "Waits on"]) {
      expect(screen.queryByRole("heading", { name })).toBeNull();
    }
  });

  it("links to the feature root's graph once launched", async () => {
    openDriver({
      id: "drv-1",
      rootId: IMPROVE.id,
      title: "Speed up sync",
      driver: { waves: 1, autoWake: true, featureRootId: FEATURE.id },
    });
    const links = await screen.findAllByRole("link", { name: /feature in Canopy/i });
    for (const link of links) {
      expect(link.getAttribute("href")).toBe(inProject(`/r/${FEATURE.id}`));
    }
    expect(screen.queryByText("Not launched yet")).toBeNull();
  });
});
