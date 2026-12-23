/**
 * The file viewer beside the chat page (W10.7). From lg up the chat page has side columns; the
 * viewer must not squeeze the chat column between them. A squeezed column reflows every row many
 * times taller, Virtuoso drops the clicked link's row from its range and mounts a new one, and
 * Escape then has no link to give focus back to (journey step file-viewer/escape-closes).
 */
import { textPart } from "@/mocks/row-builder";
import { assistantEntry, threadView, userEntry } from "@/mocks/thread-fixtures";
import type { ChatListItem } from "@/mocks/chat-list-item";
import type { RootSummary } from "@/mocks/root-summary";
import { defaultRunSettingsView } from "@pi-canopy/shared/settings/run-settings";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import type { SetupServer } from "msw/node";
import { afterEach, describe, expect, it } from "vitest";
import { renderApp } from "../render-app";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

const ROOT = "root-1";

const thread: ChatListItem = {
  id: ROOT,
  rootId: ROOT,
  parentId: null,
  kind: "head",
  title: "Files root",
  mode: "discuss",
  lifecycle: "active",
  archived: false,
  messageCount: 2,
  status: { kind: "idle" },
  dependsOn: [],
  pulledFrom: [],
  settings: defaultRunSettingsView(),
  lastActivityAt: 1_700_000_000_000,
};

const root: RootSummary = {
  id: ROOT,
  title: "Files root",
  repo: { path: "/home/u/ship", baseBranch: "main", baseSha: "6df2a91c0ffee" },
  baseShortSha: "6df2a91",
  createdAt: 1_700_000_000_000,
  lastActivityAt: 1_700_000_000_000,
  threadCount: 1,
  statusCounts: {},
};

function openChat() {
  const app = renderApp({
    path: `/r/${ROOT}/t/${ROOT}`,
    api: {
      signedIn: true,
      roots: [root],
      threads: [thread],
      threadViews: {
        [ROOT]: threadView({
          entries: [
            userEntry(1, "Open the app"),
            assistantEntry(2, { parts: [textPart("See `src/app.ts:1-2`.")], turnEnd: true }),
          ],
        }),
      },
    },
  });
  server = app.server;
  server.use(
    http.get("/api/threads/:id/files", () =>
      HttpResponse.json({
        path: "src/app.ts",
        content: "export const a = 1;\nexport const b = 2;\n",
        truncated: false,
        binary: false,
        size: 40,
        source: "worktree",
      }),
    ),
  );
  return app;
}

/** Virtuoso's mocked rows hide from role queries, so the link is found by its `data-file-link`. */
async function findFileLink(path: string): Promise<HTMLElement> {
  return waitFor(
    () => {
      const link = document.querySelector<HTMLElement>(`[data-file-link="${path}"]`);
      if (link === null) throw new Error(`no file link for ${path}`);
      return link;
    },
    { timeout: 5000 },
  );
}

/** The chat page's side columns (outline and graph), which take `w-64` each when shown. */
function sideColumns(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>("[data-column]")];
}

/** Shown on some screen width: plain `flex`, or a breakpoint `flex` (`lg:flex`, `xl:flex`). */
function mayShow(column: HTMLElement): boolean {
  return [...column.classList].some((name) => name === "flex" || name.endsWith(":flex"));
}

describe("file viewer on the chat page", () => {
  it("hides the graph column while the viewer is open, so the chat column keeps its width", async () => {
    // jsdom has no layout and no `matchMedia`, so the list scrolls the window. The columns'
    // breakpoint classes are the same at every width, and they decide what shows from lg up.
    openChat();
    const link = await findFileLink("src/app.ts");
    // The left one never shows in a session: the session list has that place.
    expect(sideColumns()).toHaveLength(2);
    expect(sideColumns().filter(mayShow)).toHaveLength(1);

    await userEvent.click(link);
    await screen.findByRole("complementary", { name: "File viewer" });
    expect(sideColumns().filter(mayShow)).toEqual([]);
    // Hidden, not unmounted: the graph keeps its state.
    expect(sideColumns()).toHaveLength(2);

    await userEvent.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("complementary", { name: "File viewer" })).not.toBeInTheDocument(),
    );
    expect(link).toBeInTheDocument();
    expect(link).toHaveFocus();
    expect(sideColumns().filter(mayShow)).toHaveLength(1);
  });
});
