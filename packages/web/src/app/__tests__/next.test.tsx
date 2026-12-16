import type { ChatListItem } from "@/mocks/chat-list-item";
import type { RootSummary } from "@/mocks/root-summary";
import type { NextRow } from "@pi-canopy/shared/contract/sync/next-rows";
import { defaultRunSettingsView } from "@pi-canopy/shared/contract/settings/run-settings";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SetupServer } from "msw/node";
import { afterEach, describe, expect, it } from "vitest";
import { inProject, renderApp } from "../render-app";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

const NOW = Date.now();

const root: RootSummary = {
  id: "r-web",
  title: "Web shell",
  repo: { path: "/code/web", baseBranch: "main", baseSha: "abc1234" },
  baseShortSha: "abc1234",
  createdAt: NOW,
  lastActivityAt: NOW,
  threadCount: 3,
  statusCounts: {},
};

const thread = (
  item: Pick<ChatListItem, "id" | "title" | "status"> & Partial<ChatListItem>,
): ChatListItem => ({
  rootId: "r-web",
  parentId: item.id === "r-web" ? null : "r-web",
  kind: item.id === "r-web" ? "head" : "fork",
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

const threads = [
  thread({ id: "r-web", title: "Web shell", status: { kind: "idle" } }),
  thread({
    id: "t-auth",
    title: "Cookie sessions",
    status: { kind: "needs_you", cause: "ask_user" },
  }),
  thread({
    id: "t-ready",
    title: "Write the docs",
    status: { kind: "ready" },
    lifecycle: "draft",
    messageCount: 0,
    brief: "Document the API\nmore",
  }),
];

const planRow: NextRow = {
  group: "plan",
  threadId: "r-web",
  shortId: "r-we",
  rootId: "r-web",
  title: "Web shell",
  lastActivityAt: NOW,
  meta: "Plan: 2 branches",
  planId: "plan-1",
  toolCallId: "call-1",
  branchCount: 2,
};

function openNext(api: { threads?: ChatListItem[]; nextPlanRows?: NextRow[] } = {}) {
  const app = renderApp({
    path: "/next",
    api: { signedIn: true, roots: [root], threads, nextPlanRows: [planRow], ...api },
  });
  server = app.server;
  return app;
}

describe("Next (W11.2)", () => {
  it("lists rows in groups and badges the nav with the row count", async () => {
    openNext();
    const needsYou = await screen.findByRole("region", { name: /Your turn/ });
    expect(within(needsYou).getByRole("link", { name: /^Cookie sessions/ })).toBeTruthy();
    const headings = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    expect(headings).toEqual(["Your turn1", "Plan to review1", "Ready1"]);
    expect(screen.getByRole("link", { name: /^Your turn, 3 to do/ })).toBeTruthy();
  });

  it("links a plan row to the plan card in the chat", async () => {
    openNext();
    const link = await screen.findByRole("link", { name: /^Web shell, Plan to review/ });
    expect(link.getAttribute("href")).toBe(inProject("/r/r-web/t/r-web#plan-plan-1"));
  });

  it("starts a Ready thread, and the row leaves", async () => {
    const app = openNext();
    const start = await screen.findByRole("button", { name: "Start Write the docs" });
    await userEvent.click(start);
    await waitFor(() => expect(app.mock.state.starts.map((s) => s.threadId)).toEqual(["t-ready"]));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Start Write the docs" })).toBeNull(),
    );
  });

  it("retries a Failed thread, and the row leaves", async () => {
    const app = openNext({
      threads: [
        ...threads,
        thread({
          id: "t-flaky",
          title: "Mock the API",
          status: { kind: "failed", reason: "Provider returned 529 overloaded" },
        }),
      ],
    });
    const failed = await screen.findByRole("region", { name: /Failed/ });
    await userEvent.click(within(failed).getByRole("button", { name: "Retry Mock the API" }));
    await waitFor(() => expect(app.mock.state.retries.map((r) => r.threadId)).toEqual(["t-flaky"]));
    await waitFor(() => expect(screen.queryByRole("region", { name: /Failed/ })).toBeNull());
  });

  it("says nothing needs you, with a link to Chats", async () => {
    openNext({ threads: [threads[0]!], nextPlanRows: [] });
    expect(await screen.findByText("Nothing needs you.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open Chats" }).getAttribute("href")).toBe(
      inProject("/chats"),
    );
  });
});
