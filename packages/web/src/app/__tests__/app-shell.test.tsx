import { sampleData } from "@/mocks/fixtures";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SetupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { renderApp } from "../render-app";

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
 * badge (a count can load before or after the nav renders).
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
    .map((link) => link.textContent.replace(/, .*$/, "").replace(/\d+\+?/g, ""));
}

describe("the header nav", () => {
  it.each([
    ["/", "Tree"],
    ["/p/p-canopy", "Tree"],
    ["/p/p-canopy/chats", "Terminals"],
    ["/?view=list", "Tree"],
    ["/r/root-canopy?view=graph&focus=t-msw", "Tree"],
    ["/r/root-canopy", "Tree"],
    ["/next", "Your turn"],
    ["/chats", "Terminals"],
    ["/chats?archived=true", "Terminals"],
    ["/r/root-canopy/t/t-router", "Terminals"],
  ])("marks only the current section's link on %s", async (path, label) => {
    expect(await currentNavLinks(path)).toEqual([label]);
  });

  it("badges Tracker with the Ready count, live, and hides it at 0", async () => {
    const data = sampleData(Date.now());
    const app = renderApp({
      path: "/p/p-canopy/terminal/all",
      api: { signedIn: true, roots: data.roots, threads: data.threads, tasks: data.tasks },
    });
    server = app.server;
    const nav = await screen.findByRole("navigation", { name: "Main" });
    // task-1 is the one Ready fixture task.
    const tracker = await within(nav).findByRole("link", { name: "Tasks, 1 ready" });
    expect(tracker).toHaveTextContent("1");
    // A thread takes it: no Ready tasks left, so no badge.
    app.mock.takeTask("task-1", "t-router");
    expect(await within(nav).findByRole("link", { name: "Tasks" })).not.toHaveTextContent(/\d/);
  });

  it.each([
    { building: true, label: /^Tree, \d+ building$/ },
    { building: false, label: /^Tree$/ },
  ])("pulses the Tree tab only while a node builds ($building)", async ({ building, label }) => {
    const data = sampleData(Date.now());
    const threads = building
      ? data.threads
      : data.threads.map((thread) =>
          thread.status.kind === "building"
            ? { ...thread, status: { kind: "idle" as const } }
            : thread,
        );
    server = renderApp({
      path: "/p/p-canopy/terminal/all",
      api: { signedIn: true, roots: data.roots, threads },
    }).server;
    const nav = await screen.findByRole("navigation", { name: "Main" });
    // The list has loaded once a session shows in it.
    const sessions = await screen.findByRole("list", { name: "All sessions" });
    await within(sessions).findAllByRole("link");
    const canopy = within(nav).getByRole("link", { name: label });
    // The dot pulses, and holds still under reduced motion.
    const dot = within(canopy).queryByTestId("nav-activity-dot");
    const classes = dot?.className.split(" ") ?? [];
    expect({
      shown: dot !== null,
      pulses: classes.includes("animate-pulse"),
      stillWhenReduced: classes.includes("motion-reduce:animate-none"),
    }).toEqual({ shown: building, pulses: building, stillWhenReduced: building });
  });

  it("titles the settings page Settings and marks no tab (FR-U2)", async () => {
    expect(await currentNavLinks("/p/p-canopy/settings")).toEqual([]);
    // The app header is named by its page, so other banners on the page cannot match.
    expect(screen.getByRole("banner", { name: "Settings" })).toBeInTheDocument();
  });
});

function openApp(path: string) {
  const data = sampleData(Date.now());
  const app = renderApp({
    path,
    api: { signedIn: true, roots: data.roots, threads: data.threads },
  });
  server = app.server;
  return app;
}

describe("the project name in the header (SE-4)", () => {
  it("names the open project and switches to the same page of another", async () => {
    const user = userEvent.setup();
    const { router } = openApp("/p/p-canopy/next");
    await user.click(await screen.findByRole("button", { name: "Project pi-canopy" }));
    const switcher = await screen.findByRole("dialog", { name: "Switch project" });
    const list = await within(switcher).findByRole("list", { name: "Projects" });
    await user.click(within(list).getByRole("button", { name: /^Ship/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/p/p-ship/next"));
    expect(screen.queryByRole("dialog", { name: "Switch project" })).toBeNull();
    expect(await screen.findByRole("button", { name: "Project Ship" })).toBeInTheDocument();
  });
});

describe("the ⋯ menu (FR-U1)", () => {
  it("lists the status card rows and the actions", async () => {
    const user = userEvent.setup();
    openApp("/p/p-canopy/next");
    await user.click(await screen.findByRole("button", { name: "More" }));
    const menu = await screen.findByRole("dialog", { name: "Menu" });
    expect(within(menu).getByRole("heading", { name: "pi-canopy" })).toBeTruthy();
    // The status rows fill from `/status` and the project settings.
    expect(await within(menu).findByText("dev")).toBeTruthy();
    for (const label of ["Project", "Server", "Runs", "Queue", "Version"]) {
      expect(within(menu).getByText(label, { selector: "dt" })).toBeTruthy();
    }
    expect(await within(menu).findByText(/^7902790 · updated \d+ h ago$/)).toBeTruthy();
    expect(await within(menu).findByText("Update to 0f3131e")).toBeTruthy();
    expect(within(menu).getByText(/^\d+ queued · \d+\/\d+$/)).toBeTruthy();
    const actions = within(menu).getByRole("navigation", { name: "Menu actions" });
    expect(
      [...actions.querySelectorAll("a, button")].map(
        (row) => row.querySelector(".font-medium")?.textContent,
      ),
    ).toEqual(["Switch project", "Project settings", "Pair a device", "Archived sessions"]);
    expect(within(actions).queryByText("Project config")).toBeNull();
  });

  it("opens Pair a device with a fresh link each time", async () => {
    const user = userEvent.setup();
    const { mock } = openApp("/p/p-canopy/next");
    await user.click(await screen.findByRole("button", { name: "More" }));
    const menu = await screen.findByRole("dialog", { name: "Menu" });
    // Rendering the menu mints nothing; only the row does.
    expect(mock.state.pairLink.mints).toBe(0);
    await user.click(within(menu).getByRole("button", { name: /Pair a device/ }));
    let dialog = await screen.findByRole("dialog", { name: "Pair a device" });
    expect(screen.queryByRole("dialog", { name: "Menu" })).toBeNull();
    expect(
      await within(dialog).findByRole("img", { name: "QR code for the pairing link" }),
    ).toBeTruthy();
    expect(mock.state.pairLink.mints).toBe(1);

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Pair a device" })).toBeNull());
    await user.click(screen.getByRole("button", { name: "More" }));
    await user.click(
      within(await screen.findByRole("dialog", { name: "Menu" })).getByRole("button", {
        name: /Pair a device/,
      }),
    );
    dialog = await screen.findByRole("dialog", { name: "Pair a device" });
    await waitFor(() =>
      expect(within(dialog).getByRole("textbox")).toHaveValue(
        `${window.location.origin}/pair#ott=mock-pair-2`,
      ),
    );
    expect(mock.state.pairLink.mints).toBe(2);
  });

  it("closes on Escape", async () => {
    const user = userEvent.setup();
    openApp("/p/p-canopy");
    await user.click(await screen.findByRole("button", { name: "More" }));
    expect(await screen.findByRole("dialog", { name: "Menu" })).toBeTruthy();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Menu" })).toBeNull());
  });

  it("switches to the same page under the picked project (FR-U4)", async () => {
    const user = userEvent.setup();
    const { router } = openApp("/p/p-canopy/next");
    await user.click(await screen.findByRole("button", { name: "More" }));
    const menu = await screen.findByRole("dialog", { name: "Menu" });
    await user.click(within(menu).getByRole("button", { name: /Switch project/ }));
    const list = await within(menu).findByRole("list", { name: "Projects" });
    const current = within(list).getByRole("button", { current: true });
    expect(current.textContent).toContain("pi-canopy");
    await user.click(within(list).getByRole("button", { name: /^Ship/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/p/p-ship/next"));
    expect(screen.queryByRole("dialog", { name: "Menu" })).toBeNull();
  });
});
