import { sampleTasks } from "@/mocks/fixtures";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SetupServer } from "msw/node";
import { afterEach, describe, expect, it } from "vitest";
import { inProject, renderApp } from "./render-app";
import "./tracker-route";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

function renderTracker(path = "/tracker", tasks = sampleTasks(Date.now())) {
  const app = renderApp({ path: inProject(path), api: { signedIn: true, tasks } });
  server = app.server;
  return app;
}

/** The row titles under a group heading, in order. */
function titlesIn(group: string): string[] {
  return within(screen.getByRole("list", { name: group }))
    .getAllByRole("button", { name: /.+/ })
    .filter((b) => !b.getAttribute("aria-label")?.endsWith(" in graph"))
    .map((b) => b.getAttribute("aria-label")?.split(", ")[0] ?? "");
}

describe("Tracker route (AC-R1)", () => {
  it("groups open tasks by kind and orders by unblocks, then newest", async () => {
    const app = renderTracker();
    await screen.findByRole("list", { name: "Bugs" });
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual([
      "Bugs2",
      "Questions1",
      "Features1",
    ]);
    // task-1 unblocks 2, so it leads though task-4 is newer.
    expect(titlesIn("Bugs")).toEqual([
      "Sync socket drops after the phone resumes from sleep",
      "Two tabs refresh the session cookie at once and one logs out",
    ]);
    expect(screen.getByText("2 bugs · 1 question · 1 feature")).toBeTruthy();
    expect(screen.getByText("unblocks 2")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /, Waiting,/ })).toHaveLength(2);
    expect(screen.getByRole("button", { name: /Show Two tabs .* in graph/ })).toBeTruthy();
    expect(app.router.state.location.pathname).toBe(inProject("/tracker"));
  });

  it("filters by state chip and keeps it in the URL", async () => {
    const app = renderTracker();
    const states = await screen.findByRole("radiogroup", { name: "State" });
    expect(within(states).getByRole("radio", { name: /All open\s*4/ })).toBeTruthy();
    await userEvent.click(within(states).getByRole("radio", { name: /Done\s*2/ }));
    await waitFor(() => expect(app.router.state.location.search).toEqual({ state: "done" }));
    expect(titlesIn("Features")).toEqual(["Dark theme tokens for the chat surfaces"]);
    expect(titlesIn("Questions")).toEqual(["Which router: TanStack or React Router?"]);
    expect(screen.queryByRole("list", { name: "Bugs" })).toBeNull();
  });

  it("filters by tag chips and search together", async () => {
    const app = renderTracker();
    const tags = await screen.findByRole("toolbar", { name: "Tags" });
    await userEvent.click(within(tags).getByRole("button", { name: "#sync, 2" }));
    await waitFor(() => expect(app.router.state.location.search).toEqual({ tag: ["sync"] }));
    expect(titlesIn("Bugs")).toEqual(["Sync socket drops after the phone resumes from sleep"]);
    expect(titlesIn("Features")).toEqual(["Show an offline banner while the socket reconnects"]);

    await userEvent.type(screen.getByRole("searchbox", { name: "Search tasks" }), "banner");
    await waitFor(() => expect(screen.queryByRole("list", { name: "Bugs" })).toBeNull());
    expect(titlesIn("Features")).toEqual(["Show an offline banner while the socket reconnects"]);
  });

  it("loads filters from the URL and clears them from No tasks match", async () => {
    renderTracker("/tracker?q=nothing-matches-this");
    expect(await screen.findByText("No tasks match")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(await screen.findByRole("list", { name: "Bugs" })).toBeTruthy();
  });

  it("shows No tasks yet for a project with no tasks", async () => {
    renderTracker("/tracker", []);
    expect(await screen.findByText("No tasks yet")).toBeTruthy();
  });

  it("opens the task sheet from a row and from ?task=", async () => {
    const app = renderTracker();
    await userEvent.click(
      await screen.findByRole("button", { name: /^Sync socket drops after the phone/ }),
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
});
