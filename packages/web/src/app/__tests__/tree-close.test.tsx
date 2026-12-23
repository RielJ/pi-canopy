import { Toaster } from "@/components/ui/sonner";
import { threadView, userEntry } from "@/mocks/thread-fixtures";
import { TREE_CLOSE_IDS, treeCloseData } from "@/mocks/tree-close-fixtures";
import { MOCK_IMPROVE_ROOT_ID } from "@/mocks/improve-mock";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SetupServer } from "msw/node";
import { toast } from "sonner";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { renderApp } from "../render-app";

// Close and Reopen a tree (`POST /threads/:id/close-tree`, `/reopen-tree`) end to end over the
// mock API, and the nav badges that must never count a put-away tree.

class StubResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
beforeAll(() => {
  vi.stubGlobal("ResizeObserver", StubResizeObserver);
  // Sonner's Toaster reads the colour scheme; jsdom has no matchMedia.
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
});
afterAll(() => vi.unstubAllGlobals());

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
  // Sonner's toasts are module state: clear them so the next test's toaster starts empty.
  toast.dismiss();
});

const IDS = TREE_CLOSE_IDS;
const PROJECT = "p-canopy";

function openApp(path: string, { running = false }: { running?: boolean } = {}) {
  const data = treeCloseData(Date.now(), { running });
  render(<Toaster />);
  const app = renderApp({
    path,
    api: {
      signedIn: true,
      ...data,
      threadViews: Object.fromEntries(
        data.threads.map((t) => [t.id, threadView({ entries: [userEntry(1, t.title)] })]),
      ),
    },
  });
  server = app.server;
  return app;
}

/** The nav's badge numbers, read from each link's spoken label (`Your turn, 2 to do`). */
async function badges(): Promise<{ next: number; improve: number }> {
  const nav = await screen.findByRole("navigation", { name: "Main" });
  const count = (label: string) => {
    const name = within(nav).getByRole("link", { name: new RegExp(`^${label}\\b`) }).textContent;
    // The spoken badge, after the label: `Your turn, 2 to do`.
    return Number(/, (\d+)/.exec(name)?.[1] ?? 0);
  };
  return { next: count("Your turn"), improve: count("Grow") };
}

async function expectBadges(expected: { next: number; improve: number }) {
  await waitFor(async () => expect(await badges()).toEqual(expected));
}

type App = ReturnType<typeof openApp>;

async function go(
  app: App,
  to: "/p/$projectId/terminal/all" | "/p/$projectId/next" | "/p/$projectId/improve",
) {
  await app.router.navigate({ to, params: { projectId: PROJECT } });
}

/** The rows of All sessions that need you, themselves or through an agent. */
async function chatsNeedsYouRows(app: App): Promise<number> {
  await go(app, "/p/$projectId/terminal/all");
  const list = await screen.findByRole("list", { name: "All sessions" });
  return within(list).queryAllByRole("link", { name: /Your turn/ }).length;
}

/** Every Next row: the Next badge counts them all. */
async function nextRows(app: App): Promise<number> {
  await go(app, "/p/$projectId/next");
  await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());
  return screen
    .queryAllByRole("region")
    .flatMap((section) => within(section).queryAllByRole("listitem")).length;
}

/** The Improve rows that are running, queued or need you: the rows the Improve badge counts. */
async function improveActiveRows(app: App): Promise<number> {
  await go(app, "/p/$projectId/improve");
  const list = await screen.findByRole("list", { name: "Grow threads" });
  return within(list)
    .queryAllByRole("listitem")
    .filter((item) => /Your turn|Building|Discussing|Queued|Completing/.test(item.textContent))
    .length;
}

async function expectPagesMatch(
  app: App,
  expected: { next: number; chats: number; improve: number },
) {
  await expectBadges({ next: expected.next, improve: expected.improve });
  await waitFor(async () => expect(await chatsNeedsYouRows(app)).toBe(expected.chats));
  await waitFor(async () => expect(await nextRows(app)).toBe(expected.next));
  await waitFor(async () => expect(await improveActiveRows(app)).toBe(expected.improve));
}

async function chooseThreadAction(name: string) {
  await userEvent.click(await screen.findByRole("button", { name: "Thread actions" }));
  await userEvent.click(await screen.findByRole("menuitem", { name }));
}

async function closeFromDialog(outcome: "Done" | "Abandoned", reason?: string) {
  const dialog = await screen.findByRole("alertdialog", { name: /^Close “/ });
  await userEvent.click(within(dialog).getByRole("radio", { name: new RegExp(`^${outcome}`) }));
  if (reason !== undefined) await userEvent.type(within(dialog).getByLabelText("Reason"), reason);
  await userEvent.click(
    within(dialog).getByRole("button", { name: /^Close (feature|chat tree)$/ }),
  );
  return dialog;
}

describe("the ⋯ menu's Close and Reopen", () => {
  it.each([
    ["the feature-root HEAD", `/p/${PROJECT}/r/${IDS.feature}/t/${IDS.feature}`, "Close feature…"],
    ["the launched driver", `/p/${PROJECT}/improve/t/${IDS.driver}`, "Close feature…"],
    ["a plain root HEAD", `/p/${PROJECT}/r/${IDS.plain}/t/${IDS.plain}`, "Close chat tree…"],
  ])("offers Close on %s", async (_where, path, label) => {
    openApp(path);
    await userEvent.click(await screen.findByRole("button", { name: "Thread actions" }));
    expect(await screen.findByRole("menuitem", { name: label })).toBeInTheDocument();
  });

  it.each([
    ["a node", `/p/${PROJECT}/r/${IDS.feature}/t/${IDS.featureAsk}`],
    ["a driver that has not launched", `/p/${PROJECT}/improve/t/${IDS.otherDriver}`],
  ])("never offers Close on %s", async (_where, path) => {
    openApp(path);
    await userEvent.click(await screen.findByRole("button", { name: "Thread actions" }));
    await screen.findByRole("menuitem", { name: "Archive" });
    expect(screen.queryByRole("menuitem", { name: /^Close (feature|chat tree)/ })).toBeNull();
  });

  it("closes a feature as Abandoned with the reason, then opens Chats", async () => {
    const app = openApp(`/p/${PROJECT}/r/${IDS.feature}/t/${IDS.feature}`);
    await chooseThreadAction("Close feature…");
    await closeFromDialog("Abandoned", "Not worth it");

    expect(await screen.findByText("Closed “Paste screenshots” as Abandoned")).toBeInTheDocument();
    await waitFor(() => expect(app.router.state.location.pathname).toBe(`/p/${PROJECT}/terminal`));
    const head = app.mock.state.threads.find((t) => t.id === IDS.feature);
    expect(head?.closed).toEqual({
      rootId: IDS.feature,
      outcome: "abandoned",
      reason: "Not worth it",
      at: expect.any(Number),
    });
    expect(head?.archived).toBe(true);
    // The task the driver took is dropped with it.
    expect(app.mock.state.tasks.find((task) => task.id === IDS.task)?.closed).toBe("dropped");
  });

  it("lists the running threads on a busy tree and keeps the dialog open", async () => {
    const app = openApp(`/p/${PROJECT}/r/${IDS.feature}/t/${IDS.feature}`, { running: true });
    await chooseThreadAction("Close feature…");
    const dialog = await closeFromDialog("Done");

    const running = await within(dialog).findByRole("list", { name: "Running threads" });
    expect(within(running).getByRole("link", { name: /Drop overlay/ })).toHaveAttribute(
      "href",
      `/p/${PROJECT}/r/${IDS.feature}/t/${IDS.featureRun}`,
    );
    expect(within(running).getByRole("link", { name: /Research paste APIs/ })).toBeInTheDocument();
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    expect(app.mock.state.threads.find((t) => t.id === IDS.feature)?.closed).toBeUndefined();
  });

  it("shows the closed banner instead of the composer, and Reopen restores the tree", async () => {
    const app = openApp(`/p/${PROJECT}/r/${IDS.feature}/t/${IDS.featureAsk}`);
    await screen.findByRole("button", { name: "Thread actions" });
    expect(screen.queryByRole("status", { name: /Feature closed/ })).toBeNull();
    // Close from the feature root, then open a node in the closed tree.
    await app.router.navigate({
      to: "/p/$projectId/r/$rootId/t/$threadId",
      params: { projectId: PROJECT, rootId: IDS.feature, threadId: IDS.feature },
    });
    await chooseThreadAction("Close feature…");
    await closeFromDialog("Done");
    await waitFor(() => expect(app.router.state.location.pathname).toBe(`/p/${PROJECT}/terminal`));
    await app.router.navigate({
      to: "/p/$projectId/r/$rootId/t/$threadId",
      params: { projectId: PROJECT, rootId: IDS.feature, threadId: IDS.featureAsk },
    });

    const banner = await screen.findByRole("status", { name: "Feature closed · Done" });
    expect(screen.queryByRole("textbox", { name: /message/i })).toBeNull();
    await userEvent.click(within(banner).getByRole("button", { name: "Reopen" }));

    await waitFor(() =>
      expect(app.mock.state.threads.find((t) => t.id === IDS.feature)?.closed).toBeUndefined(),
    );
    await waitFor(() =>
      expect(screen.queryByRole("status", { name: /Feature closed/ })).toBeNull(),
    );
    expect(app.mock.state.threads.find((t) => t.id === IDS.feature)?.archived).toBe(false);
    expect(app.mock.state.tasks.find((task) => task.id === IDS.task)?.closed).toBeNull();
  });

  it("offers Reopen, not Close or Unarchive, on a closed root", async () => {
    const app = openApp(`/p/${PROJECT}/r/${IDS.plain}/t/${IDS.plain}`);
    await chooseThreadAction("Close chat tree…");
    await closeFromDialog("Done");
    await waitFor(() => expect(app.router.state.location.pathname).toBe(`/p/${PROJECT}/terminal`));
    await app.router.navigate({
      to: "/p/$projectId/r/$rootId/t/$threadId",
      params: { projectId: PROJECT, rootId: IDS.plain, threadId: IDS.plain },
    });
    await screen.findByRole("status", { name: "Chat tree closed · Done" });
    // The banner's ⋯ menu.
    await userEvent.click(screen.getAllByRole("button", { name: "Thread actions" })[0]!);
    expect(await screen.findByRole("menuitem", { name: "Reopen chat tree" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /^Close/ })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Unarchive" })).toBeNull();
  });
});

describe("All sessions' Archived", () => {
  it("moves a closed tree out of All sessions, Next and the tracker, into Archived with its chip", async () => {
    const app = openApp(`/p/${PROJECT}/r/${IDS.feature}/t/${IDS.feature}`);
    await chooseThreadAction("Close feature…");
    await closeFromDialog("Done");
    await waitFor(() => expect(app.router.state.location.pathname).toBe(`/p/${PROJECT}/terminal`));

    await go(app, "/p/$projectId/terminal/all");
    const list = await screen.findByRole("list", { name: "All sessions" });
    await waitFor(() =>
      expect(within(list).queryByRole("link", { name: /^Paste screenshots/ })).toBeNull(),
    );
    // An agent has no row of its own: its session's row counts it.
    expect(within(list).getByRole("link", { name: /^Plain chat, 1 agent/ })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Archived" }));
    const closedList = await screen.findByRole("list", { name: "Archived sessions" });
    expect(
      await within(closedList).findByRole("link", { name: /^Paste screenshots, Closed: Done/ }),
    ).toBeInTheDocument();
    expect(within(closedList).getByLabelText("Closed: Done")).toBeInTheDocument();
    // Its nodes sit under the closed root, not listed on their own.
    expect(within(closedList).queryByRole("link", { name: /^Paste handler/ })).toBeNull();

    await go(app, "/p/$projectId/next");
    await screen.findAllByRole("region");
    expect(screen.queryByRole("link", { name: /^Paste (handler|screenshots)/ })).toBeNull();
    expect(screen.getByRole("link", { name: /^Plain question/ })).toBeInTheDocument();

    // The task the driver took is Done: off the open tracker, under Closed.
    await app.router.navigate({ to: "/p/$projectId/tracker", params: { projectId: PROJECT } });
    const status = await screen.findByRole("radiogroup", { name: "Status" });
    await waitFor(() =>
      expect(within(status).getByRole("radio", { name: /Open\s*0/ })).toBeInTheDocument(),
    );
    expect(screen.queryByRole("button", { name: /^Paste screenshots,/ })).toBeNull();
    await userEvent.click(within(status).getByRole("radio", { name: /Closed\s*1/ }));
    expect(await screen.findByRole("button", { name: /^Paste screenshots,/ })).toBeInTheDocument();

    // Reopen from the Archived row puts it all back.
    await app.router.navigate({
      to: "/p/$projectId/terminal/all",
      params: { projectId: PROJECT },
      search: { archived: true },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Reopen Paste screenshots" }));
    await waitFor(() =>
      expect(app.mock.state.threads.find((t) => t.id === IDS.feature)?.closed).toBeUndefined(),
    );
    await go(app, "/p/$projectId/terminal/all");
    const reopened = await screen.findByRole("list", { name: "All sessions" });
    expect(
      await within(reopened).findByRole("link", { name: /^Paste screenshots, \d+ agents?/ }),
    ).toBeInTheDocument();
    expect(app.mock.state.tasks.find((task) => task.id === IDS.task)?.closed).toBeNull();
  });
});

describe("the nav badges over a closed or archived tree", () => {
  // In: the feature's node and the plain root's node need you on Chats; Next adds both drivers;
  // Improve counts both drivers, plus the driver's running child when `running`.
  const OPEN = { next: 4, chats: 2, improve: 2 };
  // The feature closed: its node and its driver are gone from every badge.
  const CLOSED = { next: 2, chats: 1, improve: 1 };

  it("counts the tree, drops it after Close, and counts it again after Reopen; each badge equals its page", async () => {
    const app = openApp(`/p/${PROJECT}/terminal/all`);
    await expectPagesMatch(app, OPEN);

    await app.router.navigate({
      to: "/p/$projectId/r/$rootId/t/$threadId",
      params: { projectId: PROJECT, rootId: IDS.feature, threadId: IDS.feature },
    });
    await chooseThreadAction("Close feature…");
    await closeFromDialog("Done");
    await waitFor(() => expect(app.router.state.location.pathname).toBe(`/p/${PROJECT}/terminal`));
    await expectPagesMatch(app, CLOSED);

    await app.router.navigate({
      to: "/p/$projectId/terminal/all",
      params: { projectId: PROJECT },
      search: { archived: true },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Reopen Paste screenshots" }));
    await expectPagesMatch(app, OPEN);
  });

  it("drops a busy tree's threads after its ancestors are archived", async () => {
    const app = openApp(`/p/${PROJECT}/terminal/all`, { running: true });
    // The driver's discussing child counts on Improve; the feature's building node needs no one.
    await expectPagesMatch(app, { ...OPEN, improve: 3 });

    // Archive the feature root from Chats and the driver from its ⋯ menu.
    await go(app, "/p/$projectId/terminal/all");
    fireEvent.click(await screen.findByRole("button", { name: "Archive Paste screenshots" }));
    await waitFor(() =>
      expect(app.mock.state.threads.find((t) => t.id === IDS.feature)?.archived).toBe(true),
    );
    await app.router.navigate({
      to: "/p/$projectId/improve/t/$threadId",
      params: { projectId: PROJECT, threadId: IDS.driver },
    });
    await chooseThreadAction("Archive");
    await waitFor(() =>
      expect(app.mock.state.threads.find((t) => t.id === IDS.driver)?.archived).toBe(true),
    );
    await expectPagesMatch(app, CLOSED);
    expect(app.mock.state.threads.some((t) => t.rootId === MOCK_IMPROVE_ROOT_ID)).toBe(true);
  });
});
