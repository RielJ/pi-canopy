import {
  improveMockState,
  improveRootSummary,
  improveThread as mockImproveThread,
  MOCK_IMPROVE_ROOT_ID,
} from "@/mocks/improve-mock";
import { TINY_PNG } from "@/mocks/thread-fixtures";
import type { ChatListItem } from "@pi-canopy/shared/api/views";
import { defaultRunSettingsView } from "@pi-canopy/shared/threads/run-settings";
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

function improveThread(
  id: string,
  fields: Partial<ChatListItem> & Pick<ChatListItem, "title" | "status">,
): ChatListItem {
  return {
    id,
    rootId: MOCK_IMPROVE_ROOT_ID,
    parentId: MOCK_IMPROVE_ROOT_ID,
    kind: "side_quest",
    mode: "build",
    lifecycle: "active",
    archived: false,
    messageCount: 2,
    dependsOn: [],
    pulledFrom: [],
    settings: defaultRunSettingsView(),
    lastActivityAt: NOW,
    ...fields,
  };
}

const HEAD = improveThread(MOCK_IMPROVE_ROOT_ID, {
  kind: "head",
  parentId: null,
  title: "Improve",
  status: { kind: "idle" },
});

/** Mixed statuses, deliberately out of order. */
const THREADS: ChatListItem[] = [
  HEAD,
  improveThread("t-done", {
    title: "Done change",
    status: { kind: "done" },
    lastActivityAt: NOW - 1_000,
  }),
  improveThread("t-old", {
    title: "Old open change",
    status: { kind: "needs_you", cause: "ask_user" },
    lastActivityAt: NOW - 60_000,
  }),
  improveThread("t-dropped", {
    title: "Dropped change",
    status: { kind: "dropped" },
    lastActivityAt: NOW,
  }),
  improveThread("t-new", {
    title: "New open change",
    mode: "discuss",
    messageCount: 1,
    status: { kind: "building" },
    lastActivityAt: NOW - 10_000,
  }),
];

/** `p-canopy`'s Improve root in `GET /roots`, so the page finds its drivers. */
const ROOTS = [improveRootSummary("p-canopy", NOW)];

describe("Improve page", () => {
  it("shows the composer and the empty state before the first Send, with no mode toggle", async () => {
    const app = renderApp({
      path: "/improve",
      api: { signedIn: true, improve: improveMockState(), roots: [] },
    });
    server = app.server;

    expect(await screen.findByLabelText("Change description")).toHaveAccessibleDescription(
      "Send opens a planning chat. Nothing is built until you approve.",
    );
    expect(screen.getByText("Nothing to improve yet.")).toBeInTheDocument();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Repo path")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /\bmode\b/i })).not.toBeInTheDocument();
  });

  it("Send sends text and images to /projects/:id/improve with no mode, then opens the driver", async () => {
    const improve = improveMockState();
    const app = renderApp({ path: "/improve", api: { signedIn: true, improve, roots: [] } });
    server = app.server;

    const text = await screen.findByLabelText("Change description");
    const start = screen.getByRole("button", { name: "Send" });
    expect(start).toBeDisabled();

    await userEvent.type(text, "Make the nav sticky{Shift>}{Enter}{/Shift}with a shadow");
    const png = new File([Uint8Array.from(atob(TINY_PNG), (c) => c.charCodeAt(0))], "shot.png", {
      type: "image/png",
    });
    await userEvent.upload(screen.getByLabelText("Image files"), png);
    expect(await screen.findByRole("img", { name: "shot.png" })).toBeInTheDocument();
    await userEvent.click(start);

    await waitFor(() =>
      expect(
        app.router.state.location.pathname.startsWith(inProject("/improve/t/improve-1-")),
      ).toBe(true),
    );
    expect(improve.starts).toHaveLength(1);
    const [first] = improve.starts;
    expect(first?.projectId).toBe("p-canopy");
    expect(first?.body).toEqual({
      requestId: expect.any(String),
      text: "Make the nav sticky\nwith a shadow",
      images: [{ mimeType: "image/png", data: TINY_PNG }],
    });
    expect(first?.body).not.toHaveProperty("mode");
    // The model picker left at its default sends no settings.
    expect(first?.body).not.toHaveProperty("settings");
  });

  it("sends the picked model and thinking level in settings", async () => {
    const improve = improveMockState();
    const app = renderApp({ path: "/improve", api: { signedIn: true, improve, roots: [] } });
    server = app.server;

    const text = await screen.findByLabelText("Change description");
    await userEvent.type(text, "Dark mode");
    await userEvent.click(await screen.findByRole("button", { name: /^Model: .*Change model$/ }));
    await userEvent.click(await screen.findByRole("menuitemradio", { name: "Gemini 3 Pro" }));
    await userEvent.click(
      await screen.findByRole("button", { name: "Model: gemini-3-pro. Change model" }),
    );
    await userEvent.click(await screen.findByRole("menuitemradio", { name: "High" }));
    await userEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => expect(improve.starts).toHaveLength(1));
    expect(improve.starts[0]?.body.settings).toEqual({
      model: { provider: "google", id: "gemini-3-pro" },
      thinkingLevel: "high",
    });
    // The opened driver's model chip shows the picked model.
    expect(
      await screen.findByRole("button", { name: /^Model: gemini-3-pro\./ }, { timeout: 5000 }),
    ).toBeInTheDocument();
  });

  it("removes an attached image", async () => {
    const app = renderApp({
      path: "/improve",
      api: { signedIn: true, improve: improveMockState(), roots: [] },
    });
    server = app.server;
    await screen.findByLabelText("Change description");
    const png = new File([Uint8Array.from(atob(TINY_PNG), (c) => c.charCodeAt(0))], "a.png", {
      type: "image/png",
    });
    await userEvent.upload(screen.getByLabelText("Image files"), png);
    await userEvent.click(await screen.findByRole("button", { name: "Remove a.png" }));
    expect(screen.queryByRole("img", { name: "a.png" })).not.toBeInTheDocument();
  });

  it("Cmd+Enter starts", async () => {
    const improve = improveMockState();
    const app = renderApp({ path: "/improve", api: { signedIn: true, improve, roots: [] } });
    server = app.server;

    const text = await screen.findByLabelText("Change description");
    await userEvent.type(text, "Faster graph layout{Meta>}{Enter}{/Meta}");
    await waitFor(() =>
      expect(app.router.state.location.pathname).toMatch(/^\/p\/[^/]+\/improve\/t\//),
    );
    expect(improve.starts[0]?.body).toMatchObject({ text: "Faster graph layout" });
  });

  it("p-ship lists only its own drivers", async () => {
    const shipRoot = improveRootSummary("p-ship", NOW);
    const app = renderApp({
      path: "/p/p-ship/improve",
      api: {
        signedIn: true,
        improve: improveMockState(),
        roots: [...ROOTS, shipRoot],
        rootProjects: { [shipRoot.id]: "p-ship" },
        threads: [
          ...THREADS,
          mockImproveThread({ id: shipRoot.id, rootId: shipRoot.id, title: "Improve" }),
          mockImproveThread({ id: "t-ship", rootId: shipRoot.id, title: "Ship's driver" }),
        ],
      },
    });
    server = app.server;

    const list = await screen.findByRole("list", { name: "Improve threads" });
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((row) => row.textContent),
    ).toEqual([expect.stringContaining("Ship's driver")]);
  });

  it("lists Improve threads open first, newest first, with Done and Dropped dimmed", async () => {
    const app = renderApp({
      path: "/improve",
      api: { signedIn: true, improve: improveMockState(), threads: THREADS, roots: ROOTS },
    });
    server = app.server;

    const list = await screen.findByRole("list", { name: "Improve threads" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows.map((row) => within(row).getAllByRole("link")[0]?.textContent)).toEqual([
      "New open change",
      "Old open change",
      "Dropped change",
      "Done change",
    ]);
    expect(rows.map((row) => row.querySelector("[data-settled]") !== null)).toEqual([
      false,
      false,
      true,
      true,
    ]);
    const first = within(rows[0] ?? list);
    expect(first.getByText("1 message")).toBeInTheDocument();
    expect(first.getByText("Building")).toBeInTheDocument();
    expect(first.getByRole("link", { name: "New open change" })).toHaveAttribute(
      "href",
      inProject("/improve/t/t-new"),
    );
    expect(within(rows[1] ?? list).getByText("2 messages")).toBeInTheDocument();
  });

  it("Confirm feature complete on a row sends one confirm and the driver reads Done", async () => {
    const improve = improveMockState();
    const driver = improveThread("t-finish", {
      title: "Finished feature",
      kind: "side_quest",
      mode: "discuss",
      status: { kind: "needs_you", cause: "ask_user" },
      driver: { waves: 1, autoWake: true, progress: { done: 4, total: 4, needsYou: 0 } },
      pendingCompletion: { summary: "All four nodes merged." },
    });
    const app = renderApp({
      path: "/improve",
      api: { signedIn: true, improve, threads: [HEAD, driver], roots: ROOTS },
    });
    server = app.server;

    expect(await screen.findByText("All four nodes merged.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Confirm feature complete" }));
    const list = screen.getByRole("list", { name: "Improve threads" });
    await waitFor(() => expect(within(list).getByText("Done")).toBeInTheDocument());
    expect(improve.confirms).toEqual(["t-finish"]);
    expect(screen.queryByRole("button", { name: "Confirm feature complete" })).toBeNull();
  });

  it("shows the confirm card in the driver's chat", async () => {
    const driver = improveThread("t-finish", {
      title: "Finished feature",
      status: { kind: "needs_you", cause: "ask_user" },
      driver: { waves: 1, autoWake: true },
      pendingCompletion: { summary: "All four nodes merged." },
    });
    const app = renderApp({
      path: "/improve/t/t-finish",
      api: { signedIn: true, improve: improveMockState(), threads: [HEAD, driver], roots: ROOTS },
    });
    server = app.server;
    expect(await screen.findByText("All four nodes merged.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Confirm feature complete" })).toBeEnabled();
  });

  it("shows the empty state when the Improve root has no threads", async () => {
    const app = renderApp({
      path: "/improve",
      api: { signedIn: true, improve: improveMockState(), threads: [HEAD], roots: ROOTS },
    });
    server = app.server;
    expect(await screen.findByText("Nothing to improve yet.")).toBeInTheDocument();
    expect(screen.getByText("Describe a feature to build above.")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Describe a feature" }));
    expect(screen.getByLabelText("Change description")).toHaveFocus();
  });
});

describe("Improve chat and nav", () => {
  const api = { signedIn: true, improve: improveMockState(), threads: THREADS, roots: ROOTS };

  it("opens the chat in the Improve tab with a back arrow and the restart note", async () => {
    const app = renderApp({ path: "/improve/t/t-done", api });
    server = app.server;

    // The title becomes the crumb trail's h1 once the graph lists the path, so wait for that one.
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Done change" })).toBeInTheDocument(),
    );
    expect(screen.getByRole("region", { name: "Conversation" })).toBeInTheDocument();
    expect(await screen.findByText("Restart pi-canopy to use this change.")).toBeInTheDocument();
    // The subline drops the execution ("queued"); the status is the chip, said once.
    expect(await screen.findByText("Build", { selector: "p" })).toBeInTheDocument();
    expect(screen.queryByText("Build · Done", { selector: "p" })).toBeNull();
    const main = screen.getByRole("navigation", { name: "Main" });
    expect(within(main).getByRole("link", { name: /^Improve/ })).toHaveAttribute(
      "aria-current",
      "page",
    );

    await userEvent.click(screen.getByRole("link", { name: "Back to Improve" }));
    await waitFor(() => expect(app.router.state.location.pathname).toBe(inProject("/improve")));
  });

  it("shows no restart note on an open thread", async () => {
    const app = renderApp({ path: "/improve/t/t-new", api });
    server = app.server;
    // The title becomes the crumb trail's h1 once the graph lists the path, so wait for that one.
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "New open change" })).toBeInTheDocument(),
    );
    expect(screen.queryByText("Restart pi-canopy to use this change.")).not.toBeInTheDocument();
  });

  it("badges the Improve nav item with running, queued and needs-you threads", async () => {
    const app = renderApp({
      path: "/next",
      api: {
        ...api,
        threads: [
          ...THREADS,
          improveThread("t-queued", { title: "Queued", status: { kind: "queued", position: 1 } }),
          improveThread("t-idle", { title: "Idle", status: { kind: "idle" } }),
        ],
      },
    });
    server = app.server;
    const main = await screen.findByRole("navigation", { name: "Main" });
    // Building, Needs you and Queued; Done, Dropped, Idle and the HEAD don't count.
    expect(await within(main).findByRole("link", { name: "Improve, 3 active" })).toHaveAttribute(
      "href",
      inProject("/improve"),
    );
  });
});
