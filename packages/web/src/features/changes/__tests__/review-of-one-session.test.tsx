import { defaultRunSettingsView } from "@pi-canopy/shared/settings/run-settings";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SetupServer } from "msw/node";
import { afterEach, expect, it } from "vitest";
import { renderApp } from "@/app/render-app";
import type { ChatListItem } from "@/mocks/chat-list-item";
import type { RootSummary } from "@/mocks/root-summary";
import { threadView, userEntry } from "@/mocks/thread-fixtures";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

const ID = "root-1";
const AT = 1_700_000_000_000;
const SESSION: ChatListItem = {
  id: ID,
  rootId: ID,
  parentId: null,
  kind: "head",
  title: "Search",
  mode: "build",
  lifecycle: "active",
  archived: false,
  messageCount: 1,
  status: { kind: "idle" },
  dependsOn: [],
  pulledFrom: [],
  settings: defaultRunSettingsView(),
  lastActivityAt: AT,
};
const ROOT: RootSummary = {
  id: ID,
  title: "Search",
  repo: { path: "/repo", baseBranch: "main", baseSha: "a".repeat(40) },
  baseShortSha: "aaaaaaa",
  threadCount: 1,
  statusCounts: { idle: 1 },
  createdAt: AT,
  lastActivityAt: AT,
  feature: {
    branch: "pi-canopy/search",
    base: "main",
    mergeState: "none",
    progress: { done: 1, total: 1, needsYou: 0 },
  },
};

it("approves the changes of a session that builds without agents", async () => {
  server = renderApp({
    path: `/r/${ID}/t/${ID}?changes=all`,
    api: {
      signedIn: true,
      roots: [ROOT],
      threads: [SESSION],
      threadViews: { [ID]: threadView({ entries: [userEntry(1, "build search")] }) },
    },
  }).server;
  const dialog = await screen.findByRole("dialog");
  await userEvent.click(await within(dialog).findByRole("button", { name: "Approve" }));
  expect(await within(dialog).findByRole("button", { name: "Graft into main" })).toBeEnabled();
});
