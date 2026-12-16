import { threadView } from "@/mocks/thread-fixtures";
import type { ChatListItem } from "@/mocks/chat-list-item";
import { defaultRunSettingsView } from "@pi-canopy/shared/contract/settings/run-settings";
import { screen, waitFor, within } from "@testing-library/react";
import type { SetupServer } from "msw/node";
import { afterEach, describe, expect, it } from "vitest";
import { renderApp } from "../render-app";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

const ROOT = "root-1";
const QUEST = "quest-1";

function thread(id: string, overrides: Partial<ChatListItem> = {}): ChatListItem {
  return {
    id,
    rootId: ROOT,
    parentId: id === ROOT ? null : ROOT,
    kind: id === ROOT ? "head" : "side_quest",
    title: id === ROOT ? "Web shell" : "Audit deps",
    mode: "discuss",
    lifecycle: id === ROOT ? "active" : "draft",
    archived: false,
    messageCount: 0,
    status: id === ROOT ? { kind: "idle" } : { kind: "ready" },
    dependsOn: [],
    pulledFrom: [],
    settings: defaultRunSettingsView(),
    lastActivityAt: 1_700_000_000_000,
    ...overrides,
  };
}

function openBranch(branch: ChatListItem) {
  const app = renderApp({
    path: `/r/${ROOT}/t/${branch.id}`,
    api: {
      signedIn: true,
      threads: [thread(ROOT), branch],
      threadViews: { [branch.id]: threadView({ entries: [] }) },
    },
  });
  server = app.server;
  return app;
}

describe("a draft branch's brief (W5.1)", () => {
  it("shows the brief under the origin line", async () => {
    openBranch(thread(QUEST, { brief: "Goal: list unused deps.\nKeep it read-only." }));
    const brief = await screen.findByRole("region", { name: "Brief" });
    expect(within(brief).getByText(/Goal: list unused deps\./)).toBeVisible();
    expect(screen.getByText("Side quest from")).toBeVisible();
  });

  it("shows a pending state while the parent agent writes a side quest's brief", async () => {
    const app = openBranch(thread(QUEST));
    const brief = await screen.findByRole("region", { name: "Brief" });
    await waitFor(() =>
      expect(within(brief).getByRole("status")).toHaveTextContent(
        "Web shell is writing the brief…",
      ),
    );

    // The brief lands on the server, which pushes the thread's header.
    app.mock.state.threads = app.mock.state.threads.map((item) =>
      item.id === QUEST ? { ...item, brief: "Goal: list unused deps." } : item,
    );
    app.mock.pushThread(QUEST);
    expect(await within(brief).findByText("Goal: list unused deps.")).toBeVisible();
    expect(within(brief).queryByRole("status")).toBeNull();
  });

  it("keeps the brief once the branch started: the transcript only points to it", async () => {
    openBranch(thread(QUEST, { lifecycle: "active", status: { kind: "idle" }, brief: "Goal." }));
    const brief = await screen.findByRole("region", { name: "Brief" });
    expect(within(brief).getByText("Goal.")).toBeVisible();
  });

  it("shows no brief on a started fork that never had one", async () => {
    openBranch(thread(QUEST, { kind: "fork", lifecycle: "active", status: { kind: "idle" } }));
    await screen.findByText("Forked from");
    expect(screen.queryByRole("region", { name: "Brief" })).toBeNull();
  });

  it("shows nothing for a draft fork without a brief", async () => {
    openBranch(thread(QUEST, { kind: "fork" }));
    await screen.findByText("Forked from");
    expect(screen.queryByRole("region", { name: "Brief" })).toBeNull();
  });
});
