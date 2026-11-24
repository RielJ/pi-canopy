import { sampleData } from "@/mocks/fixtures";
import { MOCK_ROOT_PROJECTS } from "@/mocks/projects-mock";
import { formatThreadStatus } from "@pi-canopy/shared/threads/thread-status";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SetupServer } from "msw/node";
import { afterEach, describe, expect, it } from "vitest";
import { inProject, renderApp } from "./render-app";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

const NOW = Date.now();

function rowTitles(list: HTMLElement): string[] {
  return within(list)
    .getAllByRole("link")
    .map((link) => link.querySelector(".truncate")?.textContent ?? "");
}

describe("chat list", () => {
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

    const list = await screen.findByRole("list", { name: "Chats" });
    const visible = data.threads
      .filter((t) => !t.archived)
      .toSorted((a, b) => b.lastActivityAt - a.lastActivityAt);
    expect(rowTitles(list)).toEqual(visible.map((t) => t.title));

    for (const thread of visible) {
      const row = within(list).getByText(thread.title).closest("a");
      if (!row) throw new Error(`no row for ${thread.title}`);
      const rowQueries = within(row);
      expect(rowQueries.getByText(formatThreadStatus(thread.status))).toBeInTheDocument();
      expect(rowQueries.getByLabelText(`${thread.messageCount} messages`)).toBeInTheDocument();
      expect(rowQueries.queryByText("Branch") !== null).toBe(thread.kind !== "head");
      expect(row).toHaveAttribute("href", inProject(`/r/${thread.rootId}/t/${thread.id}`));
    }
    expect(within(list).getByText("2m")).toBeInTheDocument();
  });

  it("shows archived threads behind the Archived toggle and mirrors it in ?archived=", async () => {
    const app = renderApp({
      path: "/chats",
      api: { signedIn: true, rootProjects: {}, ...sampleData(NOW) },
    });
    server = app.server;

    await screen.findByRole("list", { name: "Chats" });
    expect(screen.queryByText("Old API reference draft")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("switch", { name: "Archived" }));
    expect(await screen.findByText("Old API reference draft")).toBeInTheDocument();
    expect(app.router.state.location.search).toEqual({ archived: true });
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

    const list = await screen.findByRole("list", { name: "Chats" });
    expect(rowTitles(list)).toEqual(canopy);

    await app.router.navigate({ to: "/p/$projectId/chats", params: { projectId: "p-ship" } });
    await waitFor(() =>
      expect(rowTitles(screen.getByRole("list", { name: "Chats" }))).toEqual(ship),
    );
    const shipList = screen.getByRole("list", { name: "Chats" });
    for (const link of within(shipList).getAllByRole("link")) {
      expect(link.getAttribute("href")).toMatch(/^\/p\/p-ship\/r\/root-docs\//);
    }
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
      http.get("/api/threads", () =>
        HttpResponse.json({ error: { code: "internal", message: "Disk full." } }, { status: 500 }),
      ),
    );

    expect(await screen.findByRole("list", { name: "Loading chats" })).toBeInTheDocument();
    expect(await screen.findByText("Can't load chats", {}, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getByText("Disk full.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });
});

describe("create root dialog", () => {
  async function openDialog() {
    const app = renderApp({ path: "/chats", api: { signedIn: true } });
    server = app.server;
    await screen.findByText("No chats yet");
    await userEvent.click(screen.getAllByRole("button", { name: "New chat" })[0]!);
    return { app, dialog: await screen.findByRole("dialog", { name: "New chat" }) };
  }

  it("shows validation errors and sends nothing for an empty form", async () => {
    const { app, dialog } = await openDialog();
    await userEvent.click(within(dialog).getByRole("button", { name: "Start chat" }));

    expect(await within(dialog).findByText("Enter a title.")).toBeInTheDocument();
    expect(within(dialog).getByText("Enter the repo path.")).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Title")).toHaveAttribute("aria-invalid", "true");
    expect(app.mock.state.createRootRequestIds).toEqual([]);
  });

  it("rejects a relative repo path with the shared schema's message", async () => {
    const { app, dialog } = await openDialog();
    await userEvent.type(within(dialog).getByLabelText("Title"), "Fix login");
    await userEvent.type(within(dialog).getByLabelText("Repo path"), "code/app");
    await userEvent.click(within(dialog).getByRole("button", { name: "Start chat" }));

    expect(await within(dialog).findByText("repoPath must be absolute")).toBeInTheDocument();
    expect(app.mock.state.createRootRequestIds).toEqual([]);
  });

  it("puts a repo_invalid server error on the repo path field", async () => {
    const { dialog } = await openDialog();
    await userEvent.type(within(dialog).getByLabelText("Title"), "Fix login");
    await userEvent.type(within(dialog).getByLabelText("Repo path"), "/tmp/not-a-repo");
    await userEvent.click(within(dialog).getByRole("button", { name: "Start chat" }));

    expect(
      await within(dialog).findByText("/tmp/not-a-repo is not a git repository."),
    ).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Repo path")).toHaveAttribute("aria-invalid", "true");
  });

  it("creates the root with a requestId and opens its HEAD thread", async () => {
    const { app, dialog } = await openDialog();
    await userEvent.type(within(dialog).getByLabelText("Title"), "Fix login");
    await userEvent.type(within(dialog).getByLabelText("Repo path"), "/Users/dev/code/app");
    await userEvent.type(within(dialog).getByLabelText("First message"), "Login fails on Safari");
    await userEvent.click(within(dialog).getByRole("button", { name: "Start chat" }));

    await waitFor(() =>
      expect(app.router.state.location.pathname).toMatch(/^\/p\/[^/]+\/r\/root-1-\d+\/t\//),
    );
    const [root] = app.mock.state.roots;
    expect(app.router.state.location.pathname).toBe(inProject(`/r/${root!.id}/t/${root!.id}`));
    expect(app.mock.state.createRootRequestIds).toHaveLength(1);
    expect(app.mock.state.createRootRequestIds[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(await screen.findByRole("region", { name: "Conversation" })).toBeInTheDocument();
  });
});
