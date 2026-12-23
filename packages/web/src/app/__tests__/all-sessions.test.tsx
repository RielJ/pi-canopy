import { improveRootSummary, improveThread } from "@/mocks/improve-mock";
import { MOCK_PROJECT_ID, MOCK_PROJECTS } from "@/mocks/projects-mock";
import { TINY_PNG } from "@/mocks/thread-fixtures";
import type { ChatListItem } from "@/mocks/chat-list-item";
import type { RootSummary } from "@/mocks/root-summary";
import { defaultRunSettingsView } from "@pi-canopy/shared/settings/run-settings";
import type { SavedSessionView } from "@pi-canopy/shared/tree/saved-sessions";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import type { SetupServer } from "msw/node";
import { afterEach, describe, expect, it } from "vitest";
import { inProject, renderApp } from "../render-app";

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
    lifecycle: "completed",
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

function openAll(path = "/terminal/all", savedSessions: SavedSessionView[] = []) {
  const app = renderApp({
    path: inProject(path),
    api: { signedIn: true, roots, threads, savedSessions },
  });
  server = app.server;
  return app;
}

const allList = () => screen.findByRole("list", { name: "All sessions" });
const search = () => screen.findByRole("searchbox", { name: "Search sessions" });

function rowTitles(list: HTMLElement): string[] {
  return [...list.querySelectorAll("[data-row]")].map((row) => row.textContent ?? "");
}

describe("All sessions", () => {
  it("lists one row per session beside the session list, with its agents counted", async () => {
    openAll();
    const list = await allList();
    expect(rowTitles(list)).toEqual(["Web shell", "Docs"]);
    expect(screen.getByRole("navigation", { name: "Sessions" })).toBeInTheDocument();
    const web = within(list).getByRole("link", {
      name: /^Web shell, 2 agents, Your turn[^,]*, 1 done, /,
    });
    expect(web).toHaveAttribute("href", inProject("/r/r-web/t/r-web"));
    expect(within(list).getByRole("link", { name: /^Docs, / })).not.toHaveAccessibleName(/agent/);
  });

  it("opens from the history button", async () => {
    const app = renderApp({
      path: inProject("/terminal/new"),
      api: { signedIn: true, roots, threads },
    });
    server = app.server;
    await userEvent.click(await screen.findByRole("link", { name: "All sessions" }));
    expect(await allList()).toBeInTheDocument();
  });

  it("lists only this project's sessions, and none of the Improve root's chats", async () => {
    const improveRoot = improveRootSummary(MOCK_PROJECT_ID, NOW);
    const app = renderApp({
      path: inProject("/terminal/all"),
      api: {
        signedIn: true,
        roots: [...roots, improveRoot],
        rootProjects: { "r-docs": "p-ship" },
        threads: [
          ...threads,
          improveThread({ id: "drv-1", rootId: improveRoot.id, title: "Driver: speed up sync" }),
        ],
      },
    });
    server = app.server;
    const list = await allList();
    await waitFor(() => expect(rowTitles(list)).toEqual(["Web shell"]));
  });

  it("finds a session by an agent's title and keeps the search in ?q=", async () => {
    const user = userEvent.setup();
    const app = openAll();
    await allList();
    await user.type(await search(), "ROUTER pick");
    expect(rowTitles(await allList())).toEqual(["Web shell"]);
    await waitFor(() => expect(app.router.state.location.search).toEqual({ q: "ROUTER pick" }));
    await user.clear(await search());
    await user.type(await search(), "nothing-like-it");
    expect(await screen.findByText("No sessions match.")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(rowTitles(await allList())).toHaveLength(2);
    await waitFor(() => expect(app.router.state.location.search).toEqual({}));
  });

  it("archives a session from its row, and brings it back from Archived", async () => {
    const user = userEvent.setup();
    const app = openAll();
    const isArchived = () => app.mock.state.threads.find((t) => t.id === "r-docs")?.archived;
    await user.click(within(await allList()).getByRole("button", { name: "Archive Docs" }));
    await waitFor(async () => expect(rowTitles(await allList())).toEqual(["Web shell"]));
    expect(isArchived()).toBe(true);

    await user.click(screen.getByRole("button", { name: "Archived" }));
    const archived = await screen.findByRole("list", { name: "Archived sessions" });
    expect(app.router.state.location.search).toEqual({ archived: true });
    await user.click(within(archived).getByRole("button", { name: "Unarchive Docs" }));
    await waitFor(() => expect(isArchived()).toBe(false));
  });

  it("opens from an old /chats link with its search", async () => {
    const app = openAll("/chats?q=docs&sort=status&root=r-docs");
    expect(rowTitles(await allList())).toEqual(["Docs"]);
    expect(app.router.state.location.pathname).toBe(inProject("/terminal/all"));
  });

  it("shows the server's error with a retry", async () => {
    const app = openAll();
    app.server.use(
      http.get("/api/chats", () =>
        HttpResponse.json({ error: { code: "internal", message: "Disk full." } }, { status: 500 }),
      ),
    );
    expect(await screen.findByText("Disk full.", {}, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Try again" }).length).toBeGreaterThan(0);
  });
});

describe("Saved by pi", () => {
  const SAVED: SavedSessionView[] = [
    {
      savedId: "s-1",
      firstMessage: "Why is sync slow?",
      messageCount: 9,
      modifiedAt: NOW,
      isBusy: true,
    },
    {
      savedId: "s-2",
      name: "Docs",
      firstMessage: "x",
      messageCount: 1,
      modifiedAt: NOW,
      isBusy: false,
      threadId: "r-docs",
    },
  ];
  const savedList = () => screen.findByRole("list", { name: "Saved by pi" });

  it("lists only what is not a session yet, and says when a terminal has it open", async () => {
    openAll(undefined, SAVED);
    const list = await savedList();
    expect(rowTitles(list)).toEqual(["Why is sync slow?"]);
    expect(within(list).getByText(/open in a terminal/)).toBeVisible();
  });

  it("goes on with one as a session", async () => {
    const app = openAll(undefined, SAVED);
    await userEvent.click(
      within(await savedList()).getByRole("button", { name: "Why is sync slow?" }),
    );
    await waitFor(() =>
      expect(app.router.state.location.pathname).toBe(inProject("/r/resumed-3/t/resumed-3")),
    );
    const sessions = await screen.findByRole("navigation", { name: "Sessions" });
    expect(
      await within(sessions).findByRole("link", { name: /^Why is sync slow\?/ }),
    ).toHaveAttribute("aria-current", "page");
  });

  it("shows nothing when there are none", async () => {
    openAll();
    await allList();
    expect(screen.queryByRole("heading", { name: "Saved by pi" })).toBeNull();
  });
});

describe("New session", () => {
  async function openNew(api: Parameters<typeof renderApp>[0]["api"] = { signedIn: true }) {
    const app = renderApp({ path: inProject("/terminal/new"), api });
    server = app.server;
    const page = await screen.findByRole("region", { name: "New session" });
    // Send waits for the project record, which names the repo.
    await within(page).findByRole("combobox", { name: /^Base branch: main\./ });
    return { app, page };
  }

  it("holds only the composer: no title, repo path or mode fields", async () => {
    const { app, page } = await openNew();
    expect(within(page).queryByLabelText("Title")).toBeNull();
    expect(within(page).queryByLabelText("Repo path")).toBeNull();
    expect(within(page).queryByRole("button", { name: /\bmode\b/i })).toBeNull();
    expect(within(page).getByRole("button", { name: /^Model:/ })).toBeInTheDocument();
    // Send stays off until there is a message or an image.
    const send = within(page).getByRole("button", { name: "Send" });
    expect(send).toBeDisabled();
    await userEvent.click(send);
    expect(app.mock.state.createRootRequestIds).toEqual([]);
  });

  it("sends the message, the project's repo and a requestId, then opens the HEAD chat", async () => {
    const { app, page } = await openNew();
    await userEvent.type(within(page).getByLabelText("First message"), "Login fails on Safari");
    await userEvent.click(within(page).getByRole("button", { name: "Send" }));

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
    const { app, page } = await openNew();
    await userEvent.type(within(page).getByLabelText("First message"), "Fix the tooltip");
    const png = new File([Uint8Array.from(atob(TINY_PNG), (c) => c.charCodeAt(0))], "shot.png", {
      type: "image/png",
    });
    await userEvent.upload(within(page).getByLabelText("Image files"), png);
    expect(await within(page).findByRole("img", { name: "shot.png" })).toBeInTheDocument();

    await userEvent.click(within(page).getByRole("combobox", { name: /^Base branch: main\./ }));
    await userEvent.click(await screen.findByRole("option", { name: "feat/graph-tooltip" }));
    expect(
      within(page).getByRole("combobox", { name: /^Base branch: feat\/graph-tooltip\./ }),
    ).toBeInTheDocument();

    await userEvent.click(within(page).getByRole("button", { name: /^Model:/ }));
    await userEvent.click(await screen.findByRole("menuitemradio", { name: /Gemini 3 Pro/ }));
    await userEvent.click(within(page).getByRole("button", { name: "Send" }));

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

  it("shows a server error on the page and keeps the draft", async () => {
    const { app, page } = await openNew({
      signedIn: true,
      projects: [{ ...MOCK_PROJECTS[0]!, path: "/tmp/not-a-repo" }],
    });
    await userEvent.type(within(page).getByLabelText("First message"), "Fix login");
    await userEvent.click(within(page).getByRole("button", { name: "Send" }));

    expect(
      await within(page).findByText("/tmp/not-a-repo is not a git repository."),
    ).toBeInTheDocument();
    expect(within(page).getByLabelText("First message")).toHaveValue("Fix login");
    expect(app.mock.state.roots).toEqual([]);
  });
});

describe("A link to an old Terminal tab", () => {
  it("opens the session the tab became, in place of the link", async () => {
    const app = renderApp({
      path: inProject("/terminal/tab-1"),
      api: {
        signedIn: true,
        roots,
        threads,
        sessionsOfTabs: { "tab-1": { treeId: "r-docs", threadId: "r-docs" } },
      },
    });
    server = app.server;
    await waitFor(() =>
      expect(app.router.state.location.pathname).toBe(inProject("/r/r-docs/t/r-docs")),
    );
    expect(app.router.history.length).toBe(1);
  });

  it("says the session is gone and leads to All sessions", async () => {
    const app = openAll("/terminal/tab-gone");
    expect(await screen.findByRole("alert")).toHaveTextContent("This tab has no session any more.");
    await userEvent.click(screen.getByRole("link", { name: "All sessions" }));
    await allList();
    expect(app.router.state.location.pathname).toBe(inProject("/terminal/all"));
  });
});
