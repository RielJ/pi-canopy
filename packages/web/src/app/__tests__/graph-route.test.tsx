import { createSettingsMockState } from "@/mocks/settings-mock";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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
    server = renderApp({ path: "/p/p-canopy", api: { signedIn: true } }).server;
    const heading = await screen.findByRole("heading", { level: 1, name: "Tree" });
    expect(heading.className).toContain("sr-only");
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  });

  it("asks once to finish setting up an imported project (PS-7)", async () => {
    const settings = createSettingsMockState();
    settings.projectSetups.set("p-canopy", { phase: "imported", steps: { harness: "done" } });
    server = renderApp({ path: "/p/p-canopy", api: { signedIn: true, settings } }).server;
    const prompt = await screen.findByRole("complementary", { name: "Project setup" });
    expect(within(prompt).getByRole("link", { name: "Finish setup" })).toHaveAttribute(
      "href",
      "/p/p-canopy/setup",
    );
    await userEvent.click(within(prompt).getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(prompt).not.toBeInTheDocument());
    expect(settings.projectSetups.get("p-canopy")?.phase).toBe("done");
  });
});
