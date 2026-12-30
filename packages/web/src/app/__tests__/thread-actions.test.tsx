import { Toaster } from "@/components/ui/sonner";
import type { MockForkGroup } from "@/mocks/fork-mock";
import { textPart } from "@/mocks/row-builder";
import { assistantEntry, threadView, userEntry } from "@/mocks/thread-fixtures";
import type { ChatListItem } from "@/mocks/chat-list-item";
import { defaultRunSettingsView } from "@pi-canopy/shared/settings/run-settings";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SetupServer } from "msw/node";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderApp } from "../render-app";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
  vi.unstubAllGlobals();
});

const ROOT = "root-1";

function thread(id: string, overrides: Partial<ChatListItem> = {}): ChatListItem {
  return {
    id,
    rootId: ROOT,
    parentId: id === ROOT ? null : ROOT,
    kind: id === ROOT ? "head" : "fork",
    title: `Thread ${id}`,
    mode: "discuss",
    lifecycle: "active",
    archived: false,
    messageCount: 2,
    status: { kind: "idle" },
    dependsOn: [],
    pulledFrom: [],
    settings: defaultRunSettingsView(),
    lastActivityAt: 1_700_000_000_000,
    ...overrides,
  };
}

const VIEW = threadView({
  entries: [
    userEntry(1, "Which router should we use?"),
    assistantEntry(2, { parts: [textPart("Two options.")], turnEnd: true }),
  ],
});

async function openThread({
  threadId = ROOT,
  threads = [thread(ROOT, { title: "Web shell" })],
  forkGroups = [],
  completeMs,
}: {
  threadId?: string;
  threads?: ChatListItem[];
  forkGroups?: MockForkGroup[];
  completeMs?: number;
} = {}) {
  const app = renderApp({
    path: `/r/${ROOT}/t/${threadId}`,
    api: {
      signedIn: true,
      threads,
      forkGroups,
      threadViews: Object.fromEntries(threads.map((item) => [item.id, VIEW])),
      completeMs,
    },
  });
  server = app.server;
  await screen.findByText("Two options.", { selector: "[data-row-key] *" });
  return app;
}

async function chooseThreadAction(name: string) {
  await userEvent.click(screen.getByRole("button", { name: "Thread actions" }));
  await userEvent.click(await screen.findByRole("menuitem", { name }));
}

describe("thread actions", () => {
  it("shows the thread's title in the chat bar", async () => {
    await openThread();
    expect(await screen.findByRole("heading", { name: "Web shell" })).toBeVisible();
  });

  it("asks the session for agents from its menu", async () => {
    const app = await openThread();
    await chooseThreadAction("Add agents");
    await waitFor(() =>
      expect(app.mock.state.sentMessages).toMatchObject([
        { threadId: ROOT, text: expect.stringContaining("`propose_children`") },
      ]),
    );
  });

  it("forks a Manual draft at the latest entry and shows the new branch on the card", async () => {
    const app = await openThread();
    await chooseThreadAction("Fork conversation");
    const dialog = await screen.findByRole("dialog", { name: "Fork conversation" });
    await userEvent.type(within(dialog).getByLabelText(/split hint/), "Try React Router");
    await userEvent.click(within(dialog).getByRole("button", { name: "Manual draft" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(app.mock.state.forkCalls).toEqual([
      {
        route: "fork",
        id: ROOT,
        body: {
          title: "Try React Router",
          execution: "queued",
          mode: "discuss",
          requestId: expect.any(String),
        },
      },
    ]);
    const card = await screen.findByRole("region", { name: "Fork · 0/1 settled" });
    expect(within(card).getByText("Try React Router")).toBeVisible();
  });

  it("forks from a message's menu, anchored at that entry", async () => {
    const app = await openThread();
    const [userMenu] = await screen.findAllByRole("button", { name: "Message actions" });
    await userEvent.click(userMenu!);
    await userEvent.click(await screen.findByRole("menuitem", { name: "Fork from here" }));
    const dialog = await screen.findByRole("dialog", { name: "Fork conversation" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Manual draft" }));

    await waitFor(() => expect(app.mock.state.forkCalls).toHaveLength(1));
    expect(app.mock.state.forkCalls[0]?.body).toMatchObject({
      // Rows are keyed `u<seq>`/`a<seq>`; the menu sends the row key.
      anchorKey: "u1",
      title: "Branch 1",
    });
  });

  it("spins off a side quest with an instruction", async () => {
    const app = await openThread();
    await chooseThreadAction("Spin off a side quest");
    const dialog = await screen.findByRole("dialog", { name: "Fork conversation" });
    expect(within(dialog).getByRole("tab", { name: "Side quest" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await userEvent.type(within(dialog).getByLabelText("Title"), "Theme tokens");
    await userEvent.type(within(dialog).getByLabelText("Instruction"), "Dark first.");
    await userEvent.click(within(dialog).getByRole("button", { name: "Start side quest" }));

    await waitFor(() => expect(app.mock.state.forkCalls).toHaveLength(1));
    expect(app.mock.state.forkCalls[0]).toMatchObject({
      route: "sideQuest",
      body: { title: "Theme tokens", instruction: "Dark first." },
    });
    const card = await screen.findByRole("region", { name: "Fork · 0/1 settled" });
    expect(within(card).getByText("Theme tokens")).toBeVisible();
  });

  it("asks for a side quest title before starting it", async () => {
    const app = await openThread();
    await chooseThreadAction("Spin off a side quest");
    const dialog = await screen.findByRole("dialog", { name: "Fork conversation" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Start side quest" }));
    expect(await within(dialog).findByText(/title/i, { selector: "[role='alert']" })).toBeVisible();
    expect(app.mock.state.forkCalls).toEqual([]);
  });

  it("offers Complete and Drop only on a branch that has not settled", async () => {
    await openThread();
    await userEvent.click(screen.getByRole("button", { name: "Thread actions" }));
    await screen.findByRole("menuitem", { name: "Fork conversation" });
    expect(screen.queryByRole("menuitem", { name: "Complete branch" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Drop branch" })).toBeNull();
  });

  it("drops the open branch after a confirm, with the reason", async () => {
    const app = await openThread({
      threadId: "t-a",
      threads: [thread(ROOT), thread("t-a", { title: "Branch A" })],
    });
    await chooseThreadAction("Drop branch");
    const dialog = await screen.findByRole("alertdialog", { name: "Drop “Branch A”?" });
    await userEvent.type(within(dialog).getByLabelText("Reason"), "Superseded");
    await userEvent.click(within(dialog).getByRole("button", { name: "Drop branch" }));

    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(app.mock.state.forkCalls).toEqual([
      { route: "drop", id: "t-a", body: { reason: "Superseded", requestId: expect.any(String) } },
    ]);
  });

  it("completes the open branch from the menu", async () => {
    const app = await openThread({
      threadId: "t-a",
      threads: [thread(ROOT), thread("t-a", { title: "Branch A" })],
    });
    await chooseThreadAction("Complete branch");
    await waitFor(() =>
      expect(app.mock.state.forkCalls).toEqual([
        { route: "complete", id: "t-a", body: { requestId: expect.any(String) } },
      ]),
    );
  });

  it("moves the session to its own worktree after a confirm, and offers it no more", async () => {
    const app = await openThread();
    await chooseThreadAction("Move to its own worktree");
    const dialog = await screen.findByRole("alertdialog", { name: "Move to its own worktree?" });
    expect(app.mock.state.patches).toEqual([]);
    await userEvent.click(within(dialog).getByRole("button", { name: "Move session" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(app.mock.state.patches).toMatchObject([{ threadId: ROOT, mode: "build" }]);
    await userEvent.click(screen.getByRole("button", { name: "Thread actions" }));
    await screen.findByRole("menuitem", { name: "Add agents" });
    expect(screen.queryByRole("menuitem", { name: "Move to its own worktree" })).toBeNull();
  });

  it("archives the open thread from the menu, and Undo brings it back", async () => {
    // Sonner's Toaster reads the colour scheme; jsdom has no matchMedia.
    vi.stubGlobal("matchMedia", (query: string) => ({
      media: query,
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    render(<Toaster />);
    const app = await openThread();
    const archived = () => app.mock.state.threads.find((item) => item.id === ROOT)?.archived;
    await chooseThreadAction("Archive");
    await screen.findByText("Chat archived");
    expect(archived()).toBe(true);
    // `fireEvent`: a pointer press starts Sonner's swipe, which needs `setPointerCapture`.
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(archived()).toBe(false));
    // Sonner's toasts are module state: clear them so the next test's toaster starts empty.
    toast.dismiss();
  });
});

describe("fork group card actions", () => {
  const withGroup = () =>
    openThread({
      threads: [
        thread(ROOT),
        thread("t-a", { title: "Branch A" }),
        thread("t-b", { title: "Branch B" }),
      ],
      forkGroups: [
        { id: "g1", parentId: ROOT, anchorKey: "a2", state: "open", branchIds: ["t-a", "t-b"] },
      ],
    });

  it("completes a branch from its row and counts it settled", async () => {
    const app = await withGroup();
    const card = await screen.findByRole("region", { name: "Fork · 0/2 settled" });
    await userEvent.click(within(card).getByRole("button", { name: "Complete Branch A" }));
    expect(await screen.findByRole("region", { name: "Fork · 1/2 settled" })).toBeVisible();
    expect(app.mock.state.forkCalls[0]).toMatchObject({ route: "complete", id: "t-a" });
  });

  it("replaces the Completing toast once the branch is Done", async () => {
    // Sonner's Toaster reads the colour scheme; jsdom has no matchMedia.
    vi.stubGlobal("matchMedia", (query: string) => ({
      media: query,
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    render(<Toaster />);
    await openThread({
      threads: [
        thread(ROOT),
        thread("t-a", { title: "Branch A" }),
        thread("t-b", { title: "Branch B" }),
      ],
      forkGroups: [
        { id: "g1", parentId: ROOT, anchorKey: "a2", state: "open", branchIds: ["t-a", "t-b"] },
      ],
      completeMs: 300,
    });
    const card = await screen.findByRole("region", { name: "Fork · 0/2 settled" });
    await userEvent.click(within(card).getByRole("button", { name: "Complete Branch A" }));
    expect(await screen.findByText("Completing “Branch A”")).toBeVisible();

    expect(await screen.findByText("“Branch A” is done", {}, { timeout: 3_000 })).toBeVisible();
    expect(screen.queryByText("Completing “Branch A”")).toBeNull();
  });

  it("reopens a Done branch: the settled group opens again", async () => {
    const app = await openThread({
      threads: [
        thread(ROOT),
        thread("t-a", { title: "Branch A", status: { kind: "done" }, lifecycle: "completed" }),
        thread("t-b", { title: "Branch B", status: { kind: "dropped" }, lifecycle: "dropped" }),
      ],
      forkGroups: [
        {
          id: "g1",
          parentId: ROOT,
          anchorKey: "a2",
          state: "settled",
          branchIds: ["t-a", "t-b"],
        },
      ],
    });
    const card = await screen.findByRole("region", { name: "Fork · 2/2 settled" });
    expect(within(card).queryByRole("button", { name: "Reopen Branch B" })).toBeNull();
    await userEvent.click(within(card).getByRole("button", { name: "Reopen Branch A" }));

    const reopened = await screen.findByRole("region", { name: "Fork · 1/2 settled" });
    expect(within(reopened).queryByRole("button", { name: "Reopen Branch A" })).toBeNull();
    expect(within(reopened).getByRole("button", { name: "Complete Branch A" })).toBeVisible();
    expect(app.mock.state.forkCalls).toEqual([
      { route: "reopen", id: "t-a", body: { requestId: expect.any(String) } },
    ]);
  });

  it("pulls the group's completed branches into this chat, once", async () => {
    const app = await openThread({
      threads: [
        thread(ROOT),
        thread("t-a", { title: "Branch A", status: { kind: "done" }, lifecycle: "completed" }),
        thread("t-b", { title: "Branch B" }),
      ],
      forkGroups: [
        { id: "g1", parentId: ROOT, anchorKey: "a2", state: "open", branchIds: ["t-a", "t-b"] },
      ],
    });
    const card = await screen.findByRole("region", { name: "Fork · 1/2 settled" });
    await userEvent.click(within(card).getByRole("button", { name: "Pull 1 completed now" }));

    expect(
      await screen.findByText("Pulled summary from", { selector: "[data-row-key] *" }),
    ).toHaveTextContent(/^Pulled summary from Branch A$/);
    await waitFor(() =>
      expect(within(card).queryByRole("button", { name: /completed now/ })).toBeNull(),
    );
    expect(app.mock.state.forkCalls).toEqual([
      { route: "pullForkGroup", id: "g1", body: { requestId: expect.any(String) } },
    ]);
    expect(app.mock.state.threads.find((t) => t.id === ROOT)?.pulledFrom).toEqual(["t-a"]);
  });

  it("drops a branch from its row after a confirm", async () => {
    const app = await withGroup();
    const card = await screen.findByRole("region", { name: "Fork · 0/2 settled" });
    await userEvent.click(within(card).getByRole("button", { name: "Drop Branch B" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Drop “Branch B”?" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Drop branch" }));
    expect(await screen.findByRole("region", { name: "Fork · 1/2 settled" })).toBeVisible();
    expect(app.mock.state.forkCalls[0]).toMatchObject({ route: "drop", id: "t-b" });
  });

  it("keeps the fork when the confirm is dismissed", async () => {
    const app = await withGroup();
    const card = await screen.findByRole("region", { name: "Fork · 0/2 settled" });
    await userEvent.click(within(card).getByRole("button", { name: "Cancel fork" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Cancel this fork?" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Keep fork" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(app.mock.state.forkCalls).toEqual([]);
  });

  it("cancels the fork, which drops every open branch", async () => {
    const app = await withGroup();
    const card = await screen.findByRole("region", { name: "Fork · 0/2 settled" });
    await userEvent.click(within(card).getByRole("button", { name: "Cancel fork" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Cancel this fork?" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel fork" }));
    expect(await screen.findByRole("region", { name: "Fork · 2/2 settled" })).toBeVisible();
    expect(app.mock.state.forkCalls).toEqual([
      { route: "cancelFork", id: "g1", body: { requestId: expect.any(String) } },
    ]);
  });

  it("adds a draft branch in build mode", async () => {
    const app = await withGroup();
    const card = await screen.findByRole("region", { name: "Fork · 0/2 settled" });
    await userEvent.click(within(card).getByRole("button", { name: "Add branch" }));
    const dialog = await screen.findByRole("dialog", { name: "Add branch" });
    await userEvent.type(within(dialog).getByLabelText("Title"), "Branch C");
    await userEvent.type(within(dialog).getByLabelText("Brief"), "Wire the list.");
    await userEvent.click(within(dialog).getByRole("radio", { name: "Build" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Add branch" }));

    expect(await screen.findByRole("region", { name: "Fork · 0/3 settled" })).toBeVisible();
    expect(app.mock.state.forkCalls[0]).toMatchObject({
      route: "addBranch",
      id: ROOT,
      body: { title: "Branch C", brief: "Wire the list.", mode: "build", execution: "queued" },
    });
    expect(app.mock.state.threads.find((t) => t.title === "Branch C")?.mode).toBe("build");
  });

  it("adds a branch with the execution picked, starting from the parent's", async () => {
    const app = await withGroup();
    const card = await screen.findByRole("region", { name: "Fork · 0/2 settled" });
    await userEvent.click(within(card).getByRole("button", { name: "Add branch" }));
    const dialog = await screen.findByRole("dialog", { name: "Add branch" });
    expect(within(dialog).getByRole("radio", { name: "Queued" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await userEvent.type(within(dialog).getByLabelText("Title"), "Branch C");
    await userEvent.type(within(dialog).getByLabelText("Brief"), "Wire the list.");
    await userEvent.click(within(dialog).getByRole("radio", { name: "Off-queue" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Add branch" }));

    expect(await screen.findByRole("region", { name: "Fork · 0/3 settled" })).toBeVisible();
    expect(app.mock.state.forkCalls[0]?.body).toMatchObject({ execution: "off_queue" });
    expect(
      app.mock.state.threads.find((t) => t.title === "Branch C")?.settings.buildExecution,
    ).toBe("off_queue");
  });
});
