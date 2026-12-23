import { Toaster } from "@/components/ui/sonner";
import { sampleTasks } from "@/mocks/fixtures";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import type { SetupServer } from "msw/node";
import { afterEach, describe, expect, it, vi } from "vitest";
import { inProject, renderApp } from "../render-app";
import "../tracker-route";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
  vi.unstubAllGlobals();
});

function renderTracker(path = "/tracker", tasks = sampleTasks(Date.now())) {
  const app = renderApp({ path: inProject(path), api: { signedIn: true, tasks } });
  server = app.server;
  return app;
}

/** The row titles in the list, in order. */
function titles(): string[] {
  return [...screen.getByRole("list", { name: "Tasks" }).querySelectorAll("[data-card-open]")].map(
    (b) => b.getAttribute("aria-label")?.split(", ")[0] ?? "",
  );
}

/** Counts PATCH /tasks/:id calls and remembers their bodies. */
function recordPatches(app: ReturnType<typeof renderTracker>) {
  const bodies: unknown[] = [];
  app.server.events.on("request:start", ({ request }) => {
    if (request.method === "PATCH" && /\/api\/tasks\/[^/]+$/.test(new URL(request.url).pathname))
      void request
        .clone()
        .json()
        .then((body: unknown) => bodies.push(body));
  });
  return bodies;
}

describe("Tracker route (AC-R1)", () => {
  it("lists open tasks flat, newest first, ties by id (SP-4, SP-10)", async () => {
    const app = renderTracker();
    await screen.findByRole("list", { name: "Tasks" });
    expect(titles()).toEqual([
      "Show an offline banner while the socket reconnects",
      expect.stringMatching(/^Should a reconnect replay/),
      "Two tabs refresh the session cookie at once and one logs out",
      "Sync socket drops after the phone resumes from sleep",
    ]);
    expect(screen.getByText("2 bugs · 1 question · 1 feature")).toBeTruthy();
    expect(screen.getByText("Unblocks 2")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /, Waiting,/ })).toHaveLength(2);
    expect(screen.getByRole("button", { name: /Show Two tabs .* in graph/ })).toBeTruthy();
    expect(app.router.state.location.pathname).toBe(inProject("/tracker"));
  });

  it("switches to Closed and keeps it in the URL (SP-1)", async () => {
    const app = renderTracker();
    const status = await screen.findByRole("radiogroup", { name: "Status" });
    expect(within(status).getByRole("radio", { name: /Open\s*4/ })).toBeTruthy();
    await userEvent.click(within(status).getByRole("radio", { name: /Closed\s*2/ }));
    await waitFor(() => expect(app.router.state.location.search).toEqual({ status: "closed" }));
    expect(titles()).toEqual([
      "Dark theme tokens for the chat surfaces",
      "Which router: TanStack or React Router?",
    ]);
  });

  it("maps a legacy ?state=done link to Closed (SP-8)", async () => {
    renderTracker("/tracker?state=done");
    const status = await screen.findByRole("radiogroup", { name: "Status" });
    expect(
      within(status)
        .getByRole("radio", { name: /Closed/ })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(titles()).toHaveLength(2);
  });

  it("filters by tag chips and search together", async () => {
    const app = renderTracker();
    await userEvent.click(await screen.findByRole("button", { name: "Tags" }));
    await userEvent.click(await screen.findByRole("option", { name: /#sync\s*2/ }));
    await waitFor(() => expect(app.router.state.location.search).toEqual({ tag: ["sync"] }));
    expect(titles()).toEqual([
      "Show an offline banner while the socket reconnects",
      "Sync socket drops after the phone resumes from sleep",
    ]);

    await userEvent.type(screen.getByRole("searchbox", { name: "Search tasks" }), "banner");
    await waitFor(() => expect(titles()).toHaveLength(1));
    expect(titles()).toEqual(["Show an offline banner while the socket reconnects"]);
  });

  it("filters by a Kind dropdown, shows a token, and removes it (SP-2, SP-6)", async () => {
    const app = renderTracker();
    await userEvent.click(await screen.findByRole("button", { name: "Kind" }));
    await userEvent.click(await screen.findByRole("menuitemcheckbox", { name: /Bug\s*2/ }));
    await waitFor(() => expect(app.router.state.location.search).toEqual({ kind: ["bug"] }));
    await userEvent.keyboard("{Escape}");
    expect(titles()).toEqual([
      "Two tabs refresh the session cookie at once and one logs out",
      "Sync socket drops after the phone resumes from sleep",
    ]);
    const tokens = screen.getByRole("list", { name: "Active filters" });
    await userEvent.click(within(tokens).getByRole("button", { name: "Remove Kind: Bug" }));
    await waitFor(() => expect(app.router.state.location.search).toEqual({}));
    expect(screen.queryByRole("list", { name: "Active filters" })).toBeNull();
  });

  it("sorts by the Sort menu and keeps it in the URL (SP-4)", async () => {
    const app = renderTracker();
    await userEvent.click(await screen.findByRole("button", { name: "Sort: Newest" }));
    await userEvent.click(await screen.findByRole("menuitemradio", { name: "Most unblocks" }));
    await waitFor(() => expect(app.router.state.location.search).toEqual({ sort: "unblocks" }));
    expect(titles()[0]).toBe("Sync socket drops after the phone resumes from sleep");
  });

  it("adds a tag from a card pill without opening the sheet (SP-15)", async () => {
    const app = renderTracker();
    await screen.findByRole("list", { name: "Tasks" });
    await userEvent.click(screen.getAllByRole("button", { name: "Filter by #sync" })[0]!);
    await waitFor(() => expect(app.router.state.location.search).toEqual({ tag: ["sync"] }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("filters by a card's priority chip without opening the sheet; unset shows no chip (SP-14)", async () => {
    const tasks = sampleTasks(Date.now()).map((task) =>
      task.id === "task-4" ? { ...task, priority: "high" as const } : task,
    );
    const app = renderTracker("/tracker", tasks);
    await screen.findByRole("list", { name: "Tasks" });
    const chips = screen.getAllByRole("button", { name: /^Priority: / });
    expect(chips.map((chip) => [chip.getAttribute("aria-label"), chip.textContent])).toEqual([
      ["Priority: High", "High"],
    ]);
    await userEvent.click(chips[0]!);
    await waitFor(() => expect(app.router.state.location.search).toEqual({ priority: ["high"] }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("sets a priority from the ⋯ menu with one PATCH (SP-20)", async () => {
    const app = renderTracker();
    const patches = recordPatches(app);
    const title = "Sync socket drops after the phone resumes from sleep";
    await userEvent.click(await screen.findByRole("button", { name: `Actions for ${title}` }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Priority" }));
    await userEvent.click(await screen.findByRole("menuitemradio", { name: "Urgent" }));
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]).toMatchObject({ edit: { priority: "urgent" } });
    expect(
      await screen.findByRole("button", { name: new RegExp(`^${title}, Bug, .*Priority: Urgent`) }),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("loads filters from the URL and clears them from No tasks match", async () => {
    renderTracker("/tracker?q=nothing-matches-this");
    expect(await screen.findByText("No tasks match")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(await screen.findByRole("list", { name: "Tasks" })).toBeTruthy();
  });

  it("loads an old chat-tracker link as the Tracker, dropping params it does not know", async () => {
    const app = renderTracker("/tracker?root=r-1&status=needs_you&sort=status");
    expect(await screen.findByRole("list", { name: "Tasks" })).toBeTruthy();
    expect(app.router.state.location.pathname).toBe(inProject("/tracker"));
  });

  it("shows No tasks yet for a project with no tasks", async () => {
    renderTracker("/tracker", []);
    expect(await screen.findByText("No tasks yet")).toBeTruthy();
  });

  it("opens the task sheet from a row and from ?task=", async () => {
    const app = renderTracker();
    await userEvent.click(
      await screen.findByRole("button", { name: /^Sync socket drops after the phone.*, Bug,/ }),
    );
    const sheet = await screen.findByRole("dialog");
    await waitFor(() => expect(app.router.state.location.search).toEqual({ task: "task-1" }));
    expect(within(sheet).getByText("sync-socket-drops-on-resume")).toBeTruthy();
    const blocks = within(sheet).getByRole("list", { name: "Blocks" });
    expect(within(blocks).getAllByRole("button")).toHaveLength(2);
    // Two tasks wait on task-1, so it cannot be deleted.
    expect(within(sheet).queryByRole("button", { name: "Delete" })).toBeNull();

    await userEvent.click(within(blocks).getByRole("button", { name: /offline banner/ }));
    await waitFor(() => expect(app.router.state.location.search).toEqual({ task: "task-2" }));
    const next = await screen.findByRole("dialog");
    expect(within(next).getByRole("list", { name: "Blocked by" })).toBeTruthy();
  });

  it("closes, reopens and deletes from the sheet", async () => {
    const app = renderTracker("/tracker?task=task-2");
    const sheet = await screen.findByRole("dialog");
    await userEvent.click(within(sheet).getByRole("button", { name: "Close as done" }));
    await waitFor(() =>
      expect(app.mock.state.tasks.find((t) => t.id === "task-2")?.closed).toBe("done"),
    );
    await userEvent.click(await within(sheet).findByRole("button", { name: "Reopen" }));
    await waitFor(() =>
      expect(app.mock.state.tasks.find((t) => t.id === "task-2")?.closed).toBeNull(),
    );
    await userEvent.click(await within(sheet).findByRole("button", { name: "Delete" }));
    await waitFor(() => expect(app.mock.state.tasks.some((t) => t.id === "task-2")).toBe(false));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("Start creates a root that takes the task, and the row then shows Taken (AC-R2)", async () => {
    const app = renderTracker("/tracker?task=task-1");
    const sheet = await screen.findByRole("dialog");
    await userEvent.click(within(sheet).getByRole("button", { name: "Start" }));
    const form = await screen.findByRole("form", { name: "Start task" });
    expect(within(form).getByText(/^Task: Sync socket drops/)).toBeTruthy();
    // With the task chip, an empty draft can be sent: the task is the brief.
    await userEvent.click(within(form).getByRole("button", { name: "Send" }));

    await waitFor(() =>
      expect(app.router.state.location.pathname).toMatch(/\/r\/root-[^/]+\/t\/root-/),
    );
    const [request] = app.mock.state.createRootRequests;
    expect(request?.task).toEqual({ from: "existing", taskId: "task-1" });
    expect(request?.message).toBeUndefined();
    const task = app.mock.state.tasks.find((t) => t.id === "task-1");
    expect(task?.takenBy).toMatch(/^root-/);
    expect(app.mock.state.threads.find((t) => t.id === task?.takenBy)?.taskId).toBe("task-1");

    // Back to `?task=task-1`: the sheet is open again, so the list behind it is aria-hidden.
    app.router.history.back();
    expect(
      await screen.findByRole("button", {
        name: /^Sync socket drops .*, Bug, Taken,/,
        hidden: true,
      }),
    ).toBeTruthy();
    const sheet2 = await screen.findByRole("dialog");
    expect(within(sheet2).queryByRole("button", { name: "Start" })).toBeNull();
    expect(within(sheet2).getByRole("link", { name: "Open thread" })).toBeTruthy();
  });

  it("Start without the task chip is a plain chat", async () => {
    const app = renderTracker("/tracker?task=task-2");
    const sheet = await screen.findByRole("dialog");
    await userEvent.click(within(sheet).getByRole("button", { name: "Start" }));
    const form = await screen.findByRole("form", { name: "Start task" });
    // task-2 waits on task-1, and the composer says so.
    expect(within(form).getByText(/waits on other tasks/)).toBeTruthy();
    await userEvent.click(within(form).getByRole("button", { name: "Remove task" }));
    const send = within(form).getByRole("button", { name: "Send" });
    expect(send.hasAttribute("disabled")).toBe(true);
    await userEvent.type(within(form).getByRole("textbox", { name: "First message" }), "Hi");
    await userEvent.click(send);
    await waitFor(() => expect(app.mock.state.createRootRequests).toHaveLength(1));
    expect(app.mock.state.createRootRequests[0]?.task).toBeUndefined();
    expect(app.mock.state.tasks.find((t) => t.id === "task-2")?.takenBy).toBeNull();
  });

  it("Start on a task another thread took shows task_taken and creates no root", async () => {
    const app = renderTracker("/tracker?task=task-1");
    const sheet = await screen.findByRole("dialog");
    await userEvent.click(within(sheet).getByRole("button", { name: "Start" }));
    const form = await screen.findByRole("form", { name: "Start task" });
    // Another thread takes it while the composer is open.
    app.mock.takeTask("task-1", "t-other");
    const roots = app.mock.state.roots.length;
    await userEvent.click(within(form).getByRole("button", { name: "Send" }));
    expect((await within(form).findByRole("alert")).textContent).toMatch(/has taken/);
    expect(app.mock.state.roots).toHaveLength(roots);
  });

  it("+ New task files a task and opens its sheet", async () => {
    const app = renderTracker("/tracker", []);
    await screen.findByText("No tasks yet");
    await userEvent.click(screen.getAllByRole("button", { name: "New task" })[0]!);
    const form = await screen.findByRole("form", { name: "New task" });
    expect(within(form).queryByRole("button", { name: "Attach images" })).toBeNull();
    expect(within(form).queryByRole("button", { name: /model/i })).toBeNull();
    await userEvent.type(
      within(form).getByRole("textbox", { name: "Task" }),
      "Graph cards overlap on narrow screens",
    );
    await userEvent.click(within(form).getByRole("button", { name: "Send" }));

    const sheet = await screen.findByRole("dialog", {
      name: "Graph cards overlap on narrow screens",
    });
    expect(within(sheet).getByText("Question")).toBeTruthy();
    expect(app.mock.state.tasks).toHaveLength(1);
    expect(app.router.state.location.search).toEqual({ task: app.mock.state.tasks[0]?.id });
  });

  it("edits title and tags from the sheet", async () => {
    const app = renderTracker("/tracker?task=task-2");
    const sheet = await screen.findByRole("dialog");
    await userEvent.click(within(sheet).getByRole("button", { name: "Edit" }));
    const title = within(sheet).getByRole("textbox", { name: "Title" });
    await userEvent.clear(title);
    await userEvent.type(title, "Offline banner on reconnect");
    const tags = within(sheet).getByRole("textbox", { name: "Tags" });
    await userEvent.type(tags, " #ui");
    await userEvent.click(within(sheet).getByRole("button", { name: "Save" }));
    await waitFor(() => {
      const task = app.mock.state.tasks.find((t) => t.id === "task-2");
      expect(task?.title).toBe("Offline banner on reconnect");
      expect(task?.tags).toEqual(["sync", "ui"]);
      expect(task?.slug).toBe("offline-banner");
    });
  });

  it("sets and clears the priority from the sheet's Edit form (SP-29)", async () => {
    const app = renderTracker("/tracker?task=task-2");
    const sheet = await screen.findByRole("dialog");
    expect(within(sheet).getByText("No priority")).toBeTruthy();
    await userEvent.click(within(sheet).getByRole("button", { name: "Edit" }));
    const group = within(sheet).getByRole("radiogroup", { name: "Priority" });
    await userEvent.click(within(group).getByRole("radio", { name: "High" }));
    await userEvent.click(within(sheet).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(app.mock.state.tasks.find((t) => t.id === "task-2")?.priority).toBe("high"),
    );
    expect(await within(sheet).findByText("Priority: High")).toBeTruthy();

    await userEvent.click(within(sheet).getByRole("button", { name: "Edit" }));
    const again = within(sheet).getByRole("radiogroup", { name: "Priority" });
    await userEvent.click(within(again).getByRole("radio", { name: "None" }));
    await userEvent.click(within(sheet).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(app.mock.state.tasks.find((t) => t.id === "task-2")).not.toHaveProperty("priority"),
    );
  });

  it("files a new task with the picked priority (SP-27)", async () => {
    const app = renderTracker("/tracker", []);
    await screen.findByText("No tasks yet");
    await userEvent.click(screen.getAllByRole("button", { name: "New task" })[0]!);
    const dialog = await screen.findByRole("dialog", { name: "New task" });
    const group = within(dialog).getByRole("radiogroup", { name: "Priority" });
    await userEvent.click(within(group).getByRole("radio", { name: "Urgent" }));
    await userEvent.type(within(dialog).getByRole("textbox", { name: "Task" }), "Login loops");
    await userEvent.click(within(dialog).getByRole("button", { name: "Send" }));
    await waitFor(() => expect(app.mock.state.tasks[0]?.priority).toBe("urgent"));
  });
});

describe("Tasks bulk actions (SP-21 … SP-24)", () => {
  const SYNC = "Sync socket drops after the phone resumes from sleep";
  const TABS = "Two tabs refresh the session cookie at once and one logs out";
  const OFFLINE = "Show an offline banner while the socket reconnects";

  it("keeps a seed whose PATCH failed selected and names it in a toast (SP-22)", async () => {
    // Sonner's Toaster reads the colour scheme; jsdom has no matchMedia.
    vi.stubGlobal("matchMedia", (query: string) => ({
      media: query,
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    render(<Toaster />);
    const app = renderTracker();
    app.server.use(
      http.patch("/api/tasks/task-4", () =>
        HttpResponse.json({ error: { code: "internal", message: "Disk full." } }, { status: 500 }),
      ),
    );
    await userEvent.click(await screen.findByRole("checkbox", { name: `Select ${SYNC}` }));
    await userEvent.click(screen.getByRole("checkbox", { name: `Select ${TABS}` }));
    const bar = screen.getByRole("toolbar", { name: "Selected seeds" });
    expect(within(bar).getByText("2 selected")).toBeTruthy();
    expect(screen.queryByRole("radiogroup", { name: "Status" })).toBeNull();

    await userEvent.click(within(bar).getByRole("button", { name: "Set priority" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Low" }));

    expect(await screen.findByText(`Couldn't set the priority of ${TABS}`)).toBeTruthy();
    await waitFor(() => expect(within(bar).getByText("1 selected")).toBeTruthy());
    expect(app.mock.state.tasks.find((t) => t.id === "task-1")?.priority).toBe("low");
    expect(
      screen.getByRole("checkbox", { name: `Select ${TABS}` }).getAttribute("aria-checked"),
    ).toBe("true");
    expect(
      screen.getByRole("checkbox", { name: `Select ${SYNC}` }).getAttribute("aria-checked"),
    ).toBe("false");
  });

  it("selects all in view, clears with Escape, and drops seeds that leave the view", async () => {
    const app = renderTracker();
    await userEvent.click(await screen.findByRole("checkbox", { name: `Select ${OFFLINE}` }));
    const bar = screen.getByRole("toolbar", { name: "Selected seeds" });
    await userEvent.click(within(bar).getByRole("button", { name: "Select all" }));
    expect(within(bar).getByText("4 selected")).toBeTruthy();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("toolbar", { name: "Selected seeds" })).toBeNull();

    // SP-23: a filter that hides a selected seed deselects it.
    await userEvent.click(screen.getByRole("checkbox", { name: `Select ${OFFLINE}` }));
    await app.router.navigate({ to: ".", search: { kind: ["bug"] } });
    await waitFor(() =>
      expect(screen.queryByRole("toolbar", { name: "Selected seeds" })).toBeNull(),
    );
  });
});
