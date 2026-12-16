import { screen } from "@testing-library/react";
import type { SetupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { renderApp } from "../render-app";

// The graph page reads media queries and observes its size; jsdom has neither, and no `Worker`
// (ELK's layout worker never answers, so the graph stays in its loading state).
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
});
afterAll(() => vi.unstubAllGlobals());

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

describe("Graph page", () => {
  it("has one page heading for screen readers (axe page-has-heading-one)", async () => {
    server = renderApp({ path: "/", api: { signedIn: true } }).server;
    const heading = await screen.findByRole("heading", { level: 1, name: "Canopy" });
    expect(heading.className).toContain("sr-only");
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  });
});
