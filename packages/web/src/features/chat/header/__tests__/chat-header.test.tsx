import { renderApp } from "@/app/render-app";
import { threadView } from "@/mocks/thread-fixtures";
import type { ChatListItem } from "@/mocks/chat-list-item";
import { defaultRunSettingsView } from "@pi-canopy/shared/settings/run-settings";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SetupServer } from "msw/node";
import { afterEach, describe, expect, it, vi } from "vitest";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
  vi.unstubAllGlobals();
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

function openBranch(branch: ChatListItem, root: ChatListItem = thread(ROOT)) {
  const app = renderApp({
    path: `/r/${ROOT}/t/${branch.id}`,
    api: {
      signedIn: true,
      threads: [root, branch],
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
    // The parent's title comes from the chat list, which can land after the thread's header.
    expect(await within(line).findByRole("link", { name: "Web shell" })).toBeInTheDocument();
    // Only the icon is decorative; the old notice drew a rule on each side as well.
    expect(line.querySelectorAll("[aria-hidden]")).toHaveLength(1);
  });
});

describe("a thread in an archived tree (spec §3)", () => {
  it("says the tree is archived, and Unarchive tree brings the root back", async () => {
    const app = openBranch(thread(QUEST), thread(ROOT, { archived: true }));
    const bar = await screen.findByRole("status", { name: "This tree is archived" });
    expect(within(bar).getByText("Web shell")).toBeInTheDocument();
    await userEvent.click(within(bar).getByRole("button", { name: "Unarchive tree" }));
    await waitFor(() =>
      expect(app.mock.state.patches).toContainEqual(
        expect.objectContaining({ threadId: ROOT, archived: false }),
      ),
    );
    await waitFor(() =>
      expect(screen.queryByRole("status", { name: "This tree is archived" })).toBeNull(),
    );
  });

  it("finds an archived thread's row, so its title menu offers Unarchive", async () => {
    openBranch(thread(QUEST, { archived: true }));
    await userEvent.click(await screen.findByRole("button", { name: /Audit deps/ }));
    expect(await screen.findByRole("menuitem", { name: "Unarchive" })).toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "This tree is archived" })).toBeNull();
  });
});

describe("where the session list has no column (PA-7)", () => {
  function onPhone() {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.startsWith("(max-width"),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
  }

  it("goes back to the list and steps to the agents next to this one", async () => {
    onPhone();
    openBranch(thread(QUEST, { status: { kind: "building" } }));
    const nav = await screen.findByRole("navigation", { name: "Agents in this session" });
    expect(within(nav).queryByRole("link", { name: /^Next/ })).toBeNull();
    const bar = nav.closest<HTMLElement>("[data-top-bar]")!;
    expect(within(bar).getByRole("link", { name: "Sessions" })).toHaveAttribute(
      "href",
      expect.stringMatching(/\/terminal$/),
    );
    await userEvent.click(within(nav).getByRole("link", { name: "Previous: Web shell, Idle" }));
    expect(await screen.findByRole("link", { name: /^Next: Audit deps, / })).toBeInTheDocument();
  });
});
