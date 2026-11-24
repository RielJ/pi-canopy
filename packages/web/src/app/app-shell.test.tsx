import { sampleData } from "@/mocks/fixtures";
import { screen, within } from "@testing-library/react";
import type { SetupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { renderApp } from "./render-app";

// The graph page reads media queries and observes its size; jsdom has neither.
class StubResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
/** jsdom has no `Worker`; ELK's layout worker never answers, so the graph stays in its loading state. */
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
});
afterAll(() => vi.unstubAllGlobals());

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

/**
 * The page the header marks as current, by `aria-current="page"`: each link's label without its
 * badge (the needs-you count can load before or after the nav renders).
 */
async function currentNavLinks(path: string): Promise<string[]> {
  const data = sampleData(Date.now());
  const app = renderApp({
    path,
    api: { signedIn: true, roots: data.roots, threads: data.threads },
  });
  server = app.server;
  const nav = await screen.findByRole("navigation", { name: "Main" });
  return within(nav)
    .getAllByRole("link")
    .filter((link) => link.getAttribute("aria-current") === "page")
    .map((link) => link.textContent.replace(/^\d+\+?/, "").replace(/, .*$/, ""));
}

describe("the header nav", () => {
  it.each([
    ["/", "Graph"],
    ["/p/p-canopy", "Graph"],
    ["/p/p-canopy/chats", "Chats"],
    ["/?view=list", "Graph"],
    ["/r/root-canopy?view=graph&focus=t-msw", "Graph"],
    ["/r/root-canopy", "Graph"],
    ["/next", "Next"],
    ["/tracker", "Tracker"],
    ["/chats", "Chats"],
    ["/chats?archived=true", "Chats"],
    ["/r/root-canopy/t/t-router", "Chats"],
  ])("marks only the current section's link on %s", async (path, label) => {
    expect(await currentNavLinks(path)).toEqual([label]);
  });
});
