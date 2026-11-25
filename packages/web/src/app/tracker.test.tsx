import type { ChatListItem, RootSummary } from "@pi-canopy/shared/api/views";
import { defaultRunSettingsView } from "@pi-canopy/shared/threads/run-settings";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SetupServer } from "msw/node";
import { afterEach, describe, expect, it } from "vitest";
import { inProject, renderApp } from "./render-app";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

const NOW = Date.now();

const root = (id: string, title: string): RootSummary => ({
  id,
  title,
  repo: { path: `/code/${id}`, baseBranch: "main", baseSha: "abc1234" },
  baseShortSha: "abc1234",
  createdAt: NOW,
  lastActivityAt: NOW,
  threadCount: 1,
  statusCounts: {},
});

const thread = (
  item: Pick<ChatListItem, "id" | "rootId" | "title" | "status"> & Partial<ChatListItem>,
): ChatListItem => ({
  parentId: item.id === item.rootId ? null : item.rootId,
  kind: item.id === item.rootId ? "head" : "fork",
  messageCount: 1,
  lastActivityAt: NOW,
  archived: false,
  lifecycle: "active",
  mode: "discuss",
  dependsOn: [],
  pulledFrom: [],
  settings: defaultRunSettingsView(),
  ...item,
});

const roots = [root("r-web", "Web shell"), root("r-docs", "Docs")];
const threads = [
  thread({ id: "r-web", rootId: "r-web", title: "Web shell", status: { kind: "idle" } }),
  thread({
    id: "t-router",
    rootId: "r-web",
    title: "Pick a router",
    status: { kind: "discussing" },
    tags: ["frontend"],
    lastActivityAt: NOW - 1_000,
  }),
  thread({
    id: "t-auth",
    rootId: "r-web",
    title: "Cookie sessions",
    status: { kind: "needs_you", cause: "ask_user" },
    dependsOn: ["t-router"],
    lastActivityAt: NOW - 2_000,
  }),
  thread({ id: "r-docs", rootId: "r-docs", title: "Docs", status: { kind: "building" } }),
];

function openTracker(path = "/tracker") {
  const app = renderApp({ path, api: { signedIn: true, roots, threads } });
  server = app.server;
  return app;
}

const rowTitles = (list: HTMLElement) =>
  within(list)
    .getAllByRole("link")
    .map((link) => link.textContent);

describe("Tracker (W11.1)", () => {
  it("lists every thread with its root title, tags and waits on", async () => {
    openTracker();
    const list = await screen.findByRole("list", { name: "Threads" });
    expect(rowTitles(list)).toHaveLength(4);
    const auth = screen.getByRole("link", { name: /^Cookie sessions, / });
    expect(auth.getAttribute("aria-label")).toContain("waits on");
    expect(auth.getAttribute("href")).toBe(inProject("/r/r-web/t/t-auth"));
    const router = screen.getByRole("link", { name: /^Pick a router, / });
    expect(router.getAttribute("aria-label")).toContain("Web shell, frontend");
  });

  it("reads the filter and root from the URL", async () => {
    openTracker("/tracker?q=router");
    const list = await screen.findByRole("list", { name: "Threads" });
    expect(rowTitles(list)).toEqual(["Pick a router"]);
  });

  it("scrolls to and highlights a waits on target", async () => {
    const user = userEvent.setup();
    openTracker();
    await screen.findByRole("list", { name: "Threads" });
    const go = screen.getAllByRole("button", { name: /^Go to / })[0];
    if (go === undefined) throw new Error("no waits on link");
    await user.click(go);
    const target = document.querySelector("li[data-highlighted]");
    expect(target?.textContent).toContain("Pick a router");
  });

  it("shows a no-match state when the filter hides every row", async () => {
    openTracker("/tracker?q=nothing-matches");
    expect(await screen.findByText(/No threads match/i)).toBeTruthy();
  });

  it("searches titles from the search bar and keeps the search in ?q=", async () => {
    const user = userEvent.setup();
    const app = openTracker();
    await screen.findByRole("list", { name: "Threads" });
    const search = screen.getByRole("searchbox", { name: "Search threads" });

    await user.type(search, "ROUTER");
    expect(rowTitles(screen.getByRole("list", { name: "Threads" }))).toEqual(["Pick a router"]);
    await waitFor(() => expect(app.router.state.location.search).toEqual({ q: "ROUTER" }));
    // The search has its own bar, so the filter badge does not count it.
    expect(screen.getByRole("button", { name: "Filter threads" })).toBeTruthy();

    await user.keyboard("{Escape}");
    expect(search).toHaveValue("");
    expect(rowTitles(screen.getByRole("list", { name: "Threads" }))).toHaveLength(4);
    await waitFor(() => expect(app.router.state.location.search).toEqual({}));
  });

  it("fills the search bar from the URL and empties it when the filter is cleared", async () => {
    const user = userEvent.setup();
    openTracker("/tracker?q=nothing-matches");
    const search = await screen.findByRole("searchbox", { name: "Search threads" });
    expect(search).toHaveValue("nothing-matches");

    await user.click(await screen.findByRole("button", { name: "Clear filter" }));
    expect(await screen.findByRole("list", { name: "Threads" })).toBeTruthy();
    expect(search).toHaveValue("");
  });

  it("sorts by created from the sort menu", async () => {
    const user = userEvent.setup();
    openTracker();
    await screen.findByRole("list", { name: "Threads" });
    await user.click(screen.getByRole("button", { name: "Sort: Status" }));
    await user.click(await screen.findByRole("menuitemradio", { name: "Created" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Sort: Created" })).toBeTruthy());
  });
});
