import { renderApp } from "@/app/render-app";
import { threadView } from "@/mocks/thread-fixtures";
import type { ChatListItem } from "@pi-canopy/shared/api/views";
import { defaultRunSettingsView } from "@pi-canopy/shared/threads/run-settings";
import { screen, within } from "@testing-library/react";
import type { SetupServer } from "msw/node";
import { afterEach, describe, expect, it } from "vitest";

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
    lifecycle: "active",
    archived: false,
    messageCount: 0,
    status: { kind: "idle" },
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

describe("a branch's chat header (design review finding 6)", () => {
  it("keeps the status pill and drops the Branch chip, which the crumbs already say", async () => {
    openBranch(thread(QUEST));
    const origin = await screen.findByText("Side quest from");
    const bar = origin.ownerDocument.querySelector("[data-top-bar]");
    expect(bar).not.toBeNull();
    if (!(bar instanceof HTMLElement)) return;
    expect(await within(bar).findByText("Idle")).toBeInTheDocument();
    expect(within(bar).queryByText("Branch")).toBeNull();
  });

  it("draws the origin as one quiet line: the icon and the parent link, no divider rules", async () => {
    openBranch(thread(QUEST, { kind: "fork" }));
    const line = (await screen.findByText("Forked from")).closest("p");
    expect(line).not.toBeNull();
    if (line === null) return;
    expect(within(line).getByRole("link", { name: "Web shell" })).toBeInTheDocument();
    // Only the icon is decorative; the old notice drew a rule on each side as well.
    expect(line.querySelectorAll("[aria-hidden]")).toHaveLength(1);
  });
});
