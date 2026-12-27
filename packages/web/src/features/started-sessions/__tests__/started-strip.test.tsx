import { defaultRunSettingsView } from "@pi-canopy/shared/settings/run-settings";
import type { StartedSessions } from "@pi-canopy/shared/threads/started-sessions";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SetupServer } from "msw/node";
import { afterEach, expect, it } from "vitest";
import { renderApp } from "@/app/render-app";
import type { ChatListItem } from "@/mocks/chat-list-item";
import { threadView, userEntry } from "@/mocks/thread-fixtures";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

const ID = "root-1";
const SESSIONS: StartedSessions["sessions"] = [
  { rootId: "s-1", headId: "s-1", title: "Search in settings", status: { kind: "merged" } },
  { rootId: "s-2", headId: "s-2", title: "Faster model picker", status: { kind: "building" } },
];

function openWith(started: StartedSessions) {
  const thread: ChatListItem = {
    id: ID,
    rootId: ID,
    parentId: null,
    kind: "head",
    title: "Settings and picker",
    mode: "discuss",
    lifecycle: "active",
    archived: false,
    messageCount: 1,
    status: { kind: "idle" },
    dependsOn: [],
    pulledFrom: [],
    settings: defaultRunSettingsView(),
    lastActivityAt: 1_700_000_000_000,
    started,
  };
  const app = renderApp({
    path: `/r/${ID}/t/${ID}`,
    api: {
      signedIn: true,
      threads: [thread],
      threadViews: { [ID]: threadView({ entries: [userEntry(1, "do both")] }) },
    },
  });
  server = app.server;
  return app;
}

it("links each started session, with how it is doing", async () => {
  openWith({ sessions: SESSIONS });
  const strip = await screen.findByRole("navigation", { name: "Started 2 sessions" });
  const links = within(strip).getAllByRole("link");
  expect(links.map((link) => link.textContent)).toEqual([
    "Search in settings, Merged",
    "Faster model picker, Building",
  ]);
  expect(links[1]?.getAttribute("href")).toMatch(/\/r\/s-2\/t\/s-2$/);
  expect(screen.queryByRole("region", { name: "Everything is finished" })).toBeNull();
});

it("puts the card away when the user dismisses it", async () => {
  const app = openWith({ sessions: SESSIONS, completeSummary: "Both are merged." });
  const card = await screen.findByRole("region", { name: "Everything is finished" });
  await userEvent.setup().click(within(card).getByRole("button", { name: "Dismiss" }));
  await waitFor(() =>
    expect(screen.queryByRole("region", { name: "Everything is finished" })).toBeNull(),
  );
  expect(app.mock.state.threads[0]?.started?.completeSummary).toBeUndefined();
});

it("closes the session once the user confirms that everything is finished", async () => {
  const app = openWith({ sessions: SESSIONS, completeSummary: "Both are merged." });
  const card = await screen.findByRole("region", { name: "Everything is finished" });
  expect(card).toHaveTextContent("Both are merged.");
  await userEvent.setup().click(within(card).getByRole("button", { name: "Close this session" }));
  await waitFor(() =>
    expect(screen.queryByRole("region", { name: "Everything is finished" })).toBeNull(),
  );
  expect(app.mock.state.threads[0]?.started?.completeSummary).toBeUndefined();
});
