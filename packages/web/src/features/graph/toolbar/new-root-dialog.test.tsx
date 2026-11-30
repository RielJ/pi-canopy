/**
 * Tracker FR-G1, AC-G1: the graph's Plant a root dialog starts a root on a new task of a kind, or on
 * a Ready or Waiting task picked from the Tracker.
 */
import { inProject, renderApp } from "@/app/render-app";
import { sampleTasks } from "@/mocks/fixtures";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SetupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

// The graph page observes its size and lays out in a Worker; jsdom has neither.
class StubResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
class StubWorker {
  postMessage() {}
  addEventListener() {}
  removeEventListener() {}
  terminate() {}
}
beforeAll(() => {
  vi.stubGlobal("ResizeObserver", StubResizeObserver);
  vi.stubGlobal("Worker", StubWorker);
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
  // Radix Select (the branch picker) uses pointer capture, which jsdom lacks.
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.releasePointerCapture = () => {};
});
afterAll(() => vi.unstubAllGlobals());

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

async function openDialog() {
  const app = renderApp({
    path: inProject("/"),
    api: { signedIn: true, tasks: sampleTasks(Date.now()) },
  });
  server = app.server;
  await userEvent.click(await screen.findByRole("button", { name: "Plant a root" }));
  const dialog = await screen.findByRole("dialog", { name: "Plant a root" });
  return { ...app, dialog };
}

async function send(dialog: HTMLElement) {
  const button = within(dialog).getByRole("button", { name: "Send" });
  // Send waits for the project record, which names the repo.
  await waitFor(() => expect(button).toBeEnabled());
  await userEvent.click(button);
}

describe("New root dialog (FR-G1)", () => {
  it("New root sends task {from:new, kind}; the HEAD takes the filed task", async () => {
    const { dialog, mock } = await openDialog();
    const kinds = within(dialog).getByRole("radiogroup", { name: "Task type" });
    expect(within(kinds).getByRole("radio", { name: "Auto" })).toBeChecked();
    await userEvent.click(within(kinds).getByRole("radio", { name: "Bug" }));
    // A first message is required: the task is filed from it.
    expect(within(dialog).getByRole("button", { name: "Send" })).toBeDisabled();
    await userEvent.type(within(dialog).getByLabelText("First message"), "Login flickers");
    await send(dialog);

    await waitFor(() => expect(mock.state.createRootRequests).toHaveLength(1));
    expect(mock.state.createRootRequests[0]).toMatchObject({
      message: "Login flickers",
      task: { from: "new", kind: "bug" },
    });
    const rootId = mock.state.roots[0]!.id;
    expect(mock.state.tasks.at(-1)).toMatchObject({
      title: "Login flickers",
      kind: "bug",
      takenBy: rootId,
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("From Seeds lists only Ready and Waiting tasks, searches, and sends from:existing", async () => {
    const { dialog, mock } = await openDialog();
    await userEvent.click(within(dialog).getByRole("tab", { name: "From Seeds" }));
    const list = await within(dialog).findByRole("list", { name: "Ready and Waiting tasks" });
    // task-1 is Ready, task-2 and task-3 wait; task-4 is taken, task-5 and task-6 are closed.
    expect(
      within(list)
        .getAllByRole("button")
        .map((b) => b.getAttribute("aria-label")),
    ).toEqual([
      "Sync socket drops after the phone resumes from sleep, Bug, sync-socket-drops-on-resume",
      "Show an offline banner while the socket reconnects, Feature, Waiting, offline-banner",
      expect.stringMatching(/^Should a reconnect replay .*, Question, Waiting, /),
    ]);

    await userEvent.type(within(dialog).getByRole("searchbox", { name: "Search tasks" }), "banner");
    await waitFor(() => expect(within(list).getAllByRole("button")).toHaveLength(1));
    await userEvent.click(within(list).getByRole("button", { name: /^Show an offline banner/ }));

    expect(
      within(dialog).getByText("Task: Show an offline banner while the socket reconnects"),
    ).toBeVisible();
    // A Waiting task says so.
    expect(within(dialog).getByText(/waits on other tasks/)).toBeVisible();
    await send(dialog);

    await waitFor(() => expect(mock.state.createRootRequests).toHaveLength(1));
    expect(mock.state.createRootRequests[0]?.task).toEqual({ from: "existing", taskId: "task-2" });
    expect(mock.state.tasks.find((t) => t.id === "task-2")?.takenBy).toBe(mock.state.roots[0]!.id);
  });

  it("shows a task_taken refusal inline and keeps the dialog open", async () => {
    const { dialog, mock } = await openDialog();
    await userEvent.click(within(dialog).getByRole("tab", { name: "From Seeds" }));
    await userEvent.click(
      await within(dialog).findByRole("button", { name: /^Sync socket drops/ }),
    );
    // Another thread takes the task while the composer is open.
    mock.takeTask("task-1", "t-router");
    await send(dialog);

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(/t-router has taken/);
    expect(screen.getByRole("dialog", { name: "Plant a root" })).toBeVisible();
    expect(mock.state.roots).toHaveLength(0);
  });
});
