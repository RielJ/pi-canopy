/**
 * W10.1 and W10.6: the chat header's parent line (`in Root › … › Parent`, from the root graph
 * topic; `about <short sha>` on a root), its mode chip, the title menu (rename, tags, copy link,
 * archive) and the composer placeholder.
 */
import { graphNode, graphPatch } from "@/mocks/graph-mock";
import { threadView, userEntry } from "@/mocks/thread-fixtures";
import type { ChatListItem } from "@/mocks/chat-list-item";
import type { RootSummary } from "@/mocks/root-summary";
import type { TreeNode } from "@pi-canopy/shared/tree/tree";
import type { ServerMessage } from "@pi-canopy/shared/sync/sync";
import { defaultRunSettingsView } from "@pi-canopy/shared/settings/run-settings";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SetupServer } from "msw/node";
import { afterEach, describe, expect, it, vi } from "vitest";
import { inProject, renderApp } from "../render-app";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
  vi.unstubAllGlobals();
});

const ROOT = "root-1";

function item(id: string, overrides: Partial<ChatListItem> = {}): ChatListItem {
  return {
    id,
    rootId: ROOT,
    parentId: null,
    kind: "fork",
    title: `Thread ${id}`,
    mode: "discuss",
    lifecycle: "active",
    archived: false,
    messageCount: 1,
    status: { kind: "idle" },
    dependsOn: [],
    pulledFrom: [],
    settings: defaultRunSettingsView(),
    lastActivityAt: 1_700_000_000_000,
    ...overrides,
  };
}

const threads: ChatListItem[] = [
  item(ROOT, { kind: "head", title: "Maps and sets in Std" }),
  item("syntax", { parentId: ROOT, title: "Syntax: literals and pattern matching" }),
  item("match", { parentId: "syntax", title: "Map pattern matching in match" }),
  item("guards", { parentId: "match", title: "Guards in map patterns", mode: "build" }),
  item("leaf", { parentId: "guards", title: "Guard evaluation order" }),
  item("hotfix", {
    parentId: ROOT,
    title: "Hotfix",
    mode: "build",
    settings: { ...defaultRunSettingsView(), buildExecution: "off_queue" },
  }),
];

function nodeOf(thread: ChatListItem, overrides: Partial<TreeNode> = {}): TreeNode {
  return graphNode(thread.id, {
    rootId: ROOT,
    parentId: thread.parentId,
    kind: thread.kind,
    label: thread.kind === "head" ? "HEAD" : "THREAD",
    title: thread.title,
    mode: thread.mode,
    modelShortName: "gemini-4-neon",
    ...overrides,
  });
}

const root: RootSummary = {
  id: ROOT,
  title: "Maps and sets in Std",
  repo: { path: "/home/u/ship", baseBranch: "main", baseSha: "6df2a91c0ffee" },
  baseShortSha: "6df2a91",
  createdAt: 1_700_000_000_000,
  lastActivityAt: 1_700_000_000_000,
  threadCount: threads.length,
  statusCounts: {},
};

/** The app at thread `threadId`, or at `path` (a page to open the thread from). */
function open(threadId: string, path = `/r/${ROOT}/t/${threadId}`) {
  const app = renderApp({
    path,
    api: {
      signedIn: true,
      roots: [root],
      threads,
      threadViews: Object.fromEntries(
        threads.map((thread) => [thread.id, threadView({ entries: [userEntry(1, "Hi")] })]),
      ),
    },
  });
  server = app.server;
  return app;
}

/**
 * Sends the root's graph once the page has subscribed to it `subscribes` times, as the server
 * would: each new chat page subscribes afresh and gets a `reset`.
 */
async function pushGraph(app: ReturnType<typeof open>, nodes: TreeNode[], subscribes = 1) {
  const isGraphSubscribe = (message: unknown) =>
    typeof message === "object" &&
    message !== null &&
    "type" in message &&
    message.type === "subscribe" &&
    "subscription" in message &&
    JSON.stringify(message.subscription) === JSON.stringify({ topic: "graph", rootId: ROOT });
  await waitFor(() =>
    expect(
      app.mock.state.sockets.flatMap((socket) => socket.received.filter(isGraphSubscribe)).length,
    ).toBeGreaterThanOrEqual(subscribes),
  );
  const message: ServerMessage = graphPatch({ rootId: ROOT, reset: true, upsertNodes: nodes });
  act(() => app.mock.state.sockets.forEach((socket) => socket.send(message)));
}

function crumbs() {
  return within(screen.getByRole("navigation", { name: "Thread path" }));
}

/** The visible crumb texts in order, `…` for the collapse button. */
function crumbTexts(): string[] {
  return crumbs()
    .getAllByRole("listitem")
    .map((li) => li.textContent ?? "");
}

describe("thread header", () => {
  it("shows the thread's ancestors as links above its title, which is the page heading", async () => {
    const app = open("match");
    await pushGraph(
      app,
      threads.map((thread) => nodeOf(thread)),
    );

    await waitFor(() =>
      expect(crumbTexts()).toEqual([
        "Maps and sets in Std",
        "Syntax: literals and pattern matching",
      ]),
    );
    expect(crumbs().getByRole("link", { name: "Maps and sets in Std" })).toHaveAttribute(
      "href",
      inProject(`/r/${ROOT}/t/${ROOT}`),
    );
    expect(
      crumbs().getByRole("link", { name: "Syntax: literals and pattern matching" }),
    ).toHaveAttribute("href", inProject(`/r/${ROOT}/t/syntax`));
    expect(crumbs().queryByText("Map pattern matching in match")).toBeNull();
    expect(
      screen.getByRole("heading", { level: 1, name: "Map pattern matching in match" }),
    ).toBeVisible();
    expect(screen.getByTitle("Discuss · parallel")).toHaveTextContent(/^Discuss$/);
    expect(screen.getByPlaceholderText("Discuss (parallel, off-queue)…")).toBeVisible();
    // The model moved from the subline to the composer's model chip (DR.6).
    expect(await screen.findByRole("button", { name: /^Model: .+\. Change model$/ })).toBeVisible();
  });

  it("walks leaf → parent → root by clicking crumbs; the root shows no crumbs, no Done and its base SHA", async () => {
    const user = userEvent.setup();
    const nodes = threads.map((thread) => nodeOf(thread));
    const app = open("match");
    await pushGraph(app, nodes);

    await screen.findByRole("navigation", { name: "Thread path" });
    await user.click(
      await crumbs().findByRole("link", { name: "Syntax: literals and pattern matching" }),
    );
    await waitFor(() =>
      expect(app.router.state.location.pathname).toBe(inProject(`/r/${ROOT}/t/syntax`)),
    );
    await pushGraph(app, nodes, 2);
    await waitFor(() => expect(crumbTexts()).toEqual(["Maps and sets in Std"]));

    await user.click(crumbs().getByRole("link", { name: "Maps and sets in Std" }));
    await waitFor(() =>
      expect(app.router.state.location.pathname).toBe(inProject(`/r/${ROOT}/t/${ROOT}`)),
    );
    await pushGraph(app, nodes, 3);
    expect(await screen.findByText("6df2a91")).toBeVisible();
    // The chats walked through stay mounted, hidden: only this one's chip shows.
    const chips = screen.getAllByTitle("Discuss · parallel");
    const shown = chips.filter((chip) => chip.closest('[style*="display: none"]') === null);
    expect(shown).toHaveLength(1);
    expect(shown[0]).toBeVisible();
    expect(screen.queryByRole("navigation", { name: "Thread path" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Done/ })).toBeNull();
  });

  it("collapses the middle of a long path into a … menu that links to the hidden threads", async () => {
    const user = userEvent.setup();
    const app = open("leaf");
    await pushGraph(
      app,
      threads.map((thread) => nodeOf(thread)),
    );

    await waitFor(() =>
      expect(crumbTexts()).toEqual(["Maps and sets in Std", "…", "Guards in map patterns"]),
    );
    await user.click(crumbs().getByRole("button", { name: "Show 2 more threads in the path" }));
    const menu = await screen.findByRole("menu");
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((entry) => entry.textContent),
    ).toEqual(["Syntax: literals and pattern matching", "Map pattern matching in match"]);
    await user.click(within(menu).getByRole("menuitem", { name: "Map pattern matching in match" }));
    await waitFor(() =>
      expect(app.router.state.location.pathname).toBe(inProject(`/r/${ROOT}/t/match`)),
    );
  });

  it("shows only … › parent on a phone", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      media: query,
      matches: query === "(max-width: 767px)",
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    const app = open("match");
    await pushGraph(
      app,
      threads.map((thread) => nodeOf(thread)),
    );

    await waitFor(() =>
      expect(crumbTexts()).toEqual(["…", "Syntax: literals and pattern matching"]),
    );
  });

  it("follows title changes from the graph topic", async () => {
    const app = open("match");
    await pushGraph(
      app,
      threads.map((thread) => nodeOf(thread)),
    );
    await screen.findByRole("navigation", { name: "Thread path" });
    await crumbs().findByRole("link", { name: "Syntax: literals and pattern matching" });

    const [, syntax] = threads;
    const renamed = graphPatch({
      rootId: ROOT,
      upsertNodes: [nodeOf(syntax!, { title: "Syntax only" })],
    });
    act(() => app.mock.state.sockets.forEach((socket) => socket.send(renamed)));
    expect(await crumbs().findByRole("link", { name: "Syntax only" })).toBeVisible();
  });

  it("goes back to Terminals from a root chat", async () => {
    open(ROOT);
    expect(await screen.findByRole("link", { name: "Back to Terminals" })).toHaveAttribute(
      "href",
      expect.stringMatching(/\/terminal$/),
    );
  });

  it("goes back to the parent thread once the graph lists the path", async () => {
    const app = open("match");
    await pushGraph(
      app,
      threads.map((thread) => nodeOf(thread)),
    );
    const back = await screen.findByRole("link", {
      name: "Back to Syntax: literals and pattern matching",
    });
    expect(back).toHaveAttribute("href", expect.stringMatching(`/r/${ROOT}/t/syntax$`));
    await userEvent.click(back);
    // Going up replaced the entry, so the parent's chevron goes up again, not back down to match.
    expect(await screen.findByRole("link", { name: "Back to Maps and sets in Std" })).toBeVisible();
  });

  it("goes back to the tree page it was opened from, not up to the parent", async () => {
    const app = open("match", `/r/${ROOT}?view=list`);
    await waitFor(() => expect(app.router.state.location.pathname).toBe(inProject(`/r/${ROOT}`)));
    act(() => app.router.history.push(inProject(`/r/${ROOT}/t/match`)));
    await pushGraph(
      app,
      threads.map((thread) => nodeOf(thread)),
    );
    const back = await screen.findByRole("link", { name: "Back" });
    // The href stays the way up, for open-in-new-tab.
    expect(back).toHaveAttribute("href", expect.stringMatching(`/r/${ROOT}/t/syntax$`));
    await userEvent.click(back);
    await waitFor(() => expect(app.router.state.location.pathname).toBe(inProject(`/r/${ROOT}`)));
    expect(app.router.state.location.search).toEqual({ view: "list" });
  });

  it("says Build (queued) in the placeholder and mode chip of a build thread", async () => {
    const app = open("guards");
    await pushGraph(
      app,
      threads.map((thread) => nodeOf(thread)),
    );
    expect(await screen.findByTitle("Build · queued")).toHaveTextContent(/^Build$/);
    expect(screen.getByPlaceholderText("Build (queued)…")).toBeVisible();
  });

  it("says Build (off-queue) for a build thread set to run off the queue", async () => {
    const app = open("hotfix");
    await pushGraph(
      app,
      threads.map((thread) => nodeOf(thread)),
    );
    expect(await screen.findByText("Build · off-queue")).toBeVisible();
    expect(screen.getByPlaceholderText("Build (off-queue)…")).toBeVisible();
  });

  describe("title menu", () => {
    async function openMenu(user: ReturnType<typeof userEvent.setup>) {
      const title = await screen.findByRole("button", { name: "Map pattern matching in match" });
      await user.click(title);
      return within(await screen.findByRole("menu"));
    }

    it("renames the thread in place: Enter saves, and the heading shows the new title", async () => {
      const user = userEvent.setup();
      const app = open("match");
      const menu = await openMenu(user);
      await user.click(menu.getByRole("menuitem", { name: "Rename" }));
      const field = await screen.findByRole("textbox", { name: "Chat title" });
      expect(field).toHaveFocus();
      await user.clear(field);
      await user.type(field, "Map patterns{Enter}");

      await waitFor(() =>
        expect(app.mock.state.patches).toEqual([
          expect.objectContaining({ threadId: "match", title: "Map patterns" }),
        ]),
      );
      expect(await screen.findByRole("heading", { level: 1, name: "Map patterns" })).toBeVisible();
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "Map patterns" })).toHaveFocus(),
      );
    });

    it("keeps the title when Esc cancels the rename", async () => {
      const user = userEvent.setup();
      const app = open("match");
      const menu = await openMenu(user);
      await user.click(menu.getByRole("menuitem", { name: "Rename" }));
      await user.type(await screen.findByRole("textbox", { name: "Chat title" }), "x{Escape}");

      expect(
        await screen.findByRole("button", { name: "Map pattern matching in match" }),
      ).toBeVisible();
      expect(app.mock.state.patches).toEqual([]);
    });

    it("archives the thread", async () => {
      const user = userEvent.setup();
      const app = open("match");
      const menu = await openMenu(user);
      await user.click(menu.getByRole("menuitem", { name: "Archive" }));

      await waitFor(() =>
        expect(app.mock.state.patches).toEqual([
          expect.objectContaining({ threadId: "match", archived: true }),
        ]),
      );
    });

    it("opens the tag editor from the menu; the header has no separate tag button", async () => {
      const user = userEvent.setup();
      open("match");
      const menu = await openMenu(user);
      expect(screen.queryByRole("button", { name: /^(Add|Edit) tags$/ })).toBeNull();
      await user.click(menu.getByRole("menuitem", { name: "Add tags" }));
      expect(await screen.findByRole("dialog", { name: "Tags" })).toBeVisible();
    });
  });
});
