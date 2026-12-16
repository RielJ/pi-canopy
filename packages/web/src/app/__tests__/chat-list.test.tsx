import { sampleData } from "@/mocks/fixtures";
import { improveRootSummary, improveThread } from "@/mocks/improve-mock";
import { MOCK_PROJECT_ID, MOCK_PROJECTS, MOCK_ROOT_PROJECTS } from "@/mocks/projects-mock";
import { TINY_PNG } from "@/mocks/thread-fixtures";
import type { ChatListItem } from "@/mocks/chat-list-item";
import type { RootSummary } from "@/mocks/root-summary";
import { defaultRunSettingsView } from "@pi-canopy/shared/contract/settings/run-settings";
import { formatThreadStatus } from "@pi-canopy/shared/contract/threads/thread-status";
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

/** The row links' titles, in list order. The "show in graph" links are not rows. */
function rowTitles(list: HTMLElement): string[] {
  return [...list.querySelectorAll("a[data-row]")].map((link) => link.textContent ?? "");
}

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

function openChats(path = "/chats") {
  const app = renderApp({ path, api: { signedIn: true, roots, threads } });
  server = app.server;
  return app;
}

describe("Chats", () => {
  it("lists threads newest first with Branch and status chips", async () => {
    const data = sampleData(NOW);
    // Hand the mock an unsorted list: the page must still show newest first.
    const app = renderApp({
      path: "/chats",
      // Every root in the start project, so the list shows them all.
      api: {
        signedIn: true,
        rootProjects: {},
        roots: data.roots,
        threads: data.threads.toReversed(),
      },
    });
    server = app.server;

    const list = await screen.findByRole("list", { name: "Threads" });
    const visible = data.threads
      .filter((t) => !t.archived)
      .toSorted((a, b) => b.lastActivityAt - a.lastActivityAt);
    expect(rowTitles(list)).toEqual(visible.map((t) => t.title));

    for (const thread of visible) {
      const link = within(list).getByText(thread.title, { selector: "a[data-row]" });
      const row = link.closest("li");
      if (!row) throw new Error(`no row for ${thread.title}`);
      const label = link.getAttribute("aria-label") ?? "";
      expect(label).toContain(formatThreadStatus(thread.status));
      expect(label).toContain(`${thread.messageCount} message`);
      expect(within(row).queryByText("Branch") !== null).toBe(thread.kind !== "head");
      expect(link).toHaveAttribute("href", inProject(`/r/${thread.rootId}/t/${thread.id}`));
    }
    expect(within(list).getByText("2m")).toBeInTheDocument();
  });

  it("lists only the active project's threads, and switching the URL switches the list (AC-P1)", async () => {
    const data = sampleData(NOW);
    const app = renderApp({ path: inProject("/chats"), api: { signedIn: true, ...data } });
    server = app.server;
    const titlesIn = (projectId: string | undefined) =>
      data.threads
        .filter((t) => !t.archived && MOCK_ROOT_PROJECTS[t.rootId] === projectId)
        .toSorted((a, b) => b.lastActivityAt - a.lastActivityAt)
        .map((t) => t.title);
    const canopy = titlesIn(undefined);
    const ship = titlesIn("p-ship");
    expect(ship.length).toBeGreaterThan(0);

    const list = await screen.findByRole("list", { name: "Threads" });
    expect(rowTitles(list)).toEqual(canopy);

    await app.router.navigate({ to: "/p/$projectId/chats", params: { projectId: "p-ship" } });
    await waitFor(() =>
      expect(rowTitles(screen.getByRole("list", { name: "Threads" }))).toEqual(ship),
    );
    for (const link of screen
      .getByRole("list", { name: "Threads" })
      .querySelectorAll("a[data-row]")) {
      expect(link.getAttribute("href")).toMatch(/^\/p\/p-ship\/r\/root-docs\//);
    }
  });

  it("has only search and New chat on top: no root picker, sort or filters (AC-C1)", async () => {
    openChats();
    await screen.findByRole("list", { name: "Threads" });
    expect(screen.getByRole("searchbox", { name: "Search chats" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "New chat" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Filter threads" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Sort/ })).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("leaves out the Improve root's drivers (AC-C1)", async () => {
    const improveRoot = improveRootSummary(MOCK_PROJECT_ID, NOW);
    const app = renderApp({
      path: "/chats",
      api: {
        signedIn: true,
        roots: [...roots, improveRoot],
        threads: [
          ...threads,
          improveThread({ id: "drv-1", rootId: improveRoot.id, title: "Driver: speed up sync" }),
        ],
      },
    });
    server = app.server;
    const list = await screen.findByRole("list", { name: "Threads" });
    await waitFor(() => expect(rowTitles(list)).toHaveLength(4));
    expect(within(list).queryByText("Driver: speed up sync")).toBeNull();
  });

  it("shows the message count, and n/m branches on a HEAD with branches (FR-C3)", async () => {
    openChats();
    await screen.findByRole("list", { name: "Threads" });
    const web = screen.getByRole("link", { name: /^Web shell, / });
    expect(web.getAttribute("aria-label")).toContain("1 message, 0/2 branches");
    const docs = screen.getByRole("link", { name: /^Docs, / });
    expect(docs.getAttribute("aria-label")).not.toContain("branches");
    const router = screen.getByRole("link", { name: /^Pick a router, / });
    expect(router.getAttribute("aria-label")).not.toContain("frontend");
  });

  it("searches every word of the title in any case and keeps the search in ?q=", async () => {
    const user = userEvent.setup();
    const app = openChats();
    await screen.findByRole("list", { name: "Threads" });
    const search = screen.getByRole("searchbox", { name: "Search chats" });

    await user.type(search, "ROUTER pick");
    expect(rowTitles(screen.getByRole("list", { name: "Threads" }))).toEqual(["Pick a router"]);
    await waitFor(() => expect(app.router.state.location.search).toEqual({ q: "ROUTER pick" }));

    await user.keyboard("{Escape}");
    expect(search).toHaveValue("");
    expect(rowTitles(screen.getByRole("list", { name: "Threads" }))).toHaveLength(4);
    await waitFor(() => expect(app.router.state.location.search).toEqual({}));
  });

  it("fills the search bar from the URL and empties it when the search is cleared", async () => {
    const user = userEvent.setup();
    openChats("/chats?q=nothing-matches");
    const search = await screen.findByRole("searchbox", { name: "Search chats" });
    expect(search).toHaveValue("nothing-matches");
    expect(await screen.findByText("No chats match")).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Threads" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Show all chats" }));
    expect(await screen.findByRole("list", { name: "Threads" })).toBeTruthy();
    expect(search).toHaveValue("");
  });

  it("shows archived threads behind the Archived toggle, kept in ?archived= (FR-C4)", async () => {
    const user = userEvent.setup();
    const data = { signedIn: true, rootProjects: {}, ...sampleData(NOW) };
    const app = renderApp({ path: "/chats", api: data });
    server = app.server;
    await screen.findByRole("list", { name: "Threads" });
    expect(screen.queryByText("Old API reference draft")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Closed & archived" }));
    expect(await screen.findByText("Old API reference draft")).toBeInTheDocument();
    expect(app.router.state.location.search).toEqual({ archived: true });
    const archivedTitles = data.threads.filter((t) => t.archived).map((t) => t.title);
    expect(rowTitles(screen.getByRole("list", { name: "Threads" })).toSorted()).toEqual(
      archivedTitles.toSorted(),
    );
  });

  it("archives a chat from its row, and unarchives it from the Archived view (FR-12a)", async () => {
    const user = userEvent.setup();
    const app = openChats();
    const list = await screen.findByRole("list", { name: "Threads" });
    await user.click(within(list).getByRole("button", { name: "Archive Pick a router" }));
    await waitFor(() => expect(rowTitles(list)).not.toContain("Pick a router"));
    expect(app.mock.state.threads.find((t) => t.id === "t-router")?.archived).toBe(true);

    await user.click(screen.getByRole("button", { name: "Closed & archived" }));
    await user.click(await screen.findByRole("button", { name: "Unarchive Pick a router" }));
    await waitFor(() =>
      expect(app.mock.state.threads.find((t) => t.id === "t-router")?.archived).toBe(false),
    );
  });

  it("loads an old link with root, sort and filter params as the plain list", async () => {
    openChats("/chats?root=r-docs&sort=status&status=%5B%22building%22%5D");
    const list = await screen.findByRole("list", { name: "Threads" });
    expect(rowTitles(list)).toEqual(["Web shell", "Docs", "Pick a router", "Cookie sessions"]);
  });

  it("shows the empty state with no threads", async () => {
    const app = renderApp({ path: "/chats", api: { signedIn: true } });
    server = app.server;
    expect(await screen.findByText("No chats yet")).toBeInTheDocument();
  });

  it("shows a loading skeleton, then an error with retry when the API fails", async () => {
    const app = renderApp({ path: "/chats", api: { signedIn: true } });
    server = app.server;
    const { http, HttpResponse } = await import("msw");
    app.server.use(
      http.get("/api/chats", () =>
        HttpResponse.json({ error: { code: "internal", message: "Disk full." } }, { status: 500 }),
      ),
    );

    expect(await screen.findByRole("list", { name: "Loading chats" })).toBeInTheDocument();
    expect(
      await screen.findByText("Couldn't load chats", {}, { timeout: 5000 }),
    ).toBeInTheDocument();
    expect(screen.getByText("Disk full.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });
});

describe("New chat dialog", () => {
  async function openDialog(api: Parameters<typeof renderApp>[0]["api"] = { signedIn: true }) {
    const app = renderApp({ path: "/chats", api });
    server = app.server;
    await screen.findByText("No chats yet");
    await userEvent.click(screen.getAllByRole("button", { name: "New chat" })[0]!);
    const dialog = await screen.findByRole("dialog", { name: "New chat" });
    // Send waits for the project record, which names the repo.
    await within(dialog).findByRole("combobox", { name: /^Base branch: main\./ });
    return { app, dialog };
  }

  it("holds only the composer: no title, repo path or mode fields", async () => {
    const { app, dialog } = await openDialog();
    expect(within(dialog).queryByLabelText("Title")).toBeNull();
    expect(within(dialog).queryByLabelText("Repo path")).toBeNull();
    expect(within(dialog).queryByRole("button", { name: /\bmode\b/i })).toBeNull();
    expect(within(dialog).getByRole("button", { name: /^Model:/ })).toBeInTheDocument();
    // Send stays off until there is a message or an image.
    const send = within(dialog).getByRole("button", { name: "Send" });
    expect(send).toBeDisabled();
    await userEvent.click(send);
    expect(app.mock.state.createRootRequestIds).toEqual([]);
  });

  it("sends the message, the project's repo and a requestId, then opens the HEAD chat", async () => {
    const { app, dialog } = await openDialog();
    await userEvent.type(within(dialog).getByLabelText("First message"), "Login fails on Safari");
    await userEvent.click(within(dialog).getByRole("button", { name: "Send" }));

    await waitFor(() =>
      expect(app.router.state.location.pathname).toMatch(/^\/p\/[^/]+\/r\/root-1-\d+\/t\//),
    );
    const [root] = app.mock.state.roots;
    expect(app.router.state.location.pathname).toBe(inProject(`/r/${root!.id}/t/${root!.id}`));
    expect(root!.title).toBe("Login fails on Safari");
    expect(app.mock.state.createRootRequests).toEqual([
      {
        requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
        projectId: "p-canopy",
        repoPath: "/Users/dev/code/pi-canopy",
        message: "Login fails on Safari",
      },
    ]);
    const conversation = await screen.findByRole("region", { name: "Conversation" });
    // The first message is in the transcript, not only in the header's title.
    await waitFor(() =>
      expect(within(conversation).getAllByText("Login fails on Safari")).toHaveLength(2),
    );
    expect(within(conversation).queryByText("No such thread")).toBeNull();
  });

  it("sends images, the picked base branch and the picked model", async () => {
    const { app, dialog } = await openDialog();
    await userEvent.type(within(dialog).getByLabelText("First message"), "Fix the tooltip");
    const png = new File([Uint8Array.from(atob(TINY_PNG), (c) => c.charCodeAt(0))], "shot.png", {
      type: "image/png",
    });
    await userEvent.upload(within(dialog).getByLabelText("Image files"), png);
    expect(await within(dialog).findByRole("img", { name: "shot.png" })).toBeInTheDocument();

    await userEvent.click(within(dialog).getByRole("combobox", { name: /^Base branch: main\./ }));
    await userEvent.click(await screen.findByRole("option", { name: "feat/graph-tooltip" }));
    expect(
      within(dialog).getByRole("combobox", { name: /^Base branch: feat\/graph-tooltip\./ }),
    ).toBeInTheDocument();

    await userEvent.click(within(dialog).getByRole("button", { name: /^Model:/ }));
    await userEvent.click(await screen.findByRole("menuitemradio", { name: /Gemini 3 Pro/ }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Send" }));

    await waitFor(() => expect(app.mock.state.createRootRequests).toHaveLength(1));
    expect(app.mock.state.createRootRequests[0]).toMatchObject({
      message: "Fix the tooltip",
      images: [{ mimeType: "image/png", data: TINY_PNG }],
      baseBranch: "feat/graph-tooltip",
      settings: { model: { provider: "google", id: "gemini-3-pro" } },
    });
    // The opened chat's model chip shows the picked model.
    expect(
      await screen.findByRole("button", { name: /^Model: gemini-3-pro\./ }, { timeout: 5000 }),
    ).toBeInTheDocument();
  });

  it("shows a server error in the dialog and keeps the draft", async () => {
    const { app, dialog } = await openDialog({
      signedIn: true,
      projects: [{ ...MOCK_PROJECTS[0]!, path: "/tmp/not-a-repo" }],
    });
    await userEvent.type(within(dialog).getByLabelText("First message"), "Fix login");
    await userEvent.click(within(dialog).getByRole("button", { name: "Send" }));

    expect(
      await within(dialog).findByText("/tmp/not-a-repo is not a git repository."),
    ).toBeInTheDocument();
    expect(within(dialog).getByLabelText("First message")).toHaveValue("Fix login");
    expect(app.mock.state.roots).toEqual([]);
  });
});
