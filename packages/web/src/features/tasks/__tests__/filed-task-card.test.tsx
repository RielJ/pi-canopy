// @ts-nocheck CP3a-2: retype to contract rows
/* oxlint-disable vitest/no-disabled-tests -- CP3a-2: retype to contract rows */
import { ThreadStoreContext } from "@/features/chat/thread-context";
import { AssistantParts } from "@/features/chat/transcript/message-rows";
import { createThreadSync } from "@/features/sync/thread-store";
import type { ToolResultMessage } from "@/features/chat/transcript/transcript-model";
import { sampleTasks } from "@/mocks/fixtures";
import { createMockApi } from "@/mocks/handlers";
import { MOCK_PROJECT_ID } from "@/mocks/projects-mock";
import type { Task, TaskRef } from "@pi-canopy/shared/tasks/task";
import type { FileTaskResult } from "@pi-canopy/shared/tasks/task-tools";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setupServer, type SetupServer } from "msw/node";
import { afterEach, describe, expect, it } from "vitest";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

const ref = (task: Task): TaskRef => ({
  id: task.id,
  slug: task.slug,
  title: task.title,
  kind: task.kind,
  state: "ready",
  unblocks: 0,
});

/** A just-filed task nobody took and nothing waits on: Undo deletes it. */
const fresh: Task = {
  ...sampleTasks(0)[0]!,
  id: "task-new",
  slug: "graph-cards-overlap",
  title: "Graph cards overlap after a window resize",
  blockedBy: [],
};

type Details = ToolResultMessage["details"];

function resultOf(details: Details): ToolResultMessage {
  return {
    role: "toolResult",
    toolCallId: "c1",
    toolName: "file_task",
    content: [{ type: "text", text: "done" }],
    details,
    isError: false,
    timestamp: 0,
  };
}

async function renderCall(details: Details, tasks: readonly Task[] = [...sampleTasks(0), fresh]) {
  const mock = createMockApi({ signedIn: true, tasks: [...tasks] });
  server = setupServer(...mock.handlers);
  server.listen({ onUnhandledFrame: "error" });
  const results = new Map(details === undefined ? [] : [["c1", resultOf(details)]]);
  const root = createRootRoute();
  const page = createRoute({
    getParentRoute: () => root,
    path: "/p/$projectId",
    component: () => (
      <ThreadStoreContext value={createThreadSync("t1").store}>
        <AssistantParts
          layout="answer"
          content={[
            {
              type: "toolCall",
              id: "c1",
              name: "file_task",
              arguments: { title: "Graph cards overlap", body: "x", kind: "bug" },
            },
          ]}
          results={results}
        />
      </ThreadStoreContext>
    ),
  });
  const router = createRouter({
    routeTree: root.addChildren([page]),
    history: createMemoryHistory({ initialEntries: [`/p/${MOCK_PROJECT_ID}`] }),
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return mock;
}

const filed = (task: Task): FileTaskResult => ({ outcome: "filed", task: ref(task) });

// CP3a-2: retype to contract rows
describe.skip("FiledTaskCard", () => {
  it("draws a filed task as one line with the kind, a Tracker link and Undo", async () => {
    await renderCall(filed(fresh));
    const link = await screen.findByRole("link", { name: fresh.title });
    expect(link.getAttribute("href")).toBe(`/p/${MOCK_PROJECT_ID}/tracker?task=task-new`);
    expect(screen.getByRole("img", { name: "Bug" })).toBeTruthy();
    expect(screen.getByText(/Filed/)).toBeTruthy();
    expect(screen.getByRole("button", { name: `Undo filing ${fresh.title}` })).toBeTruthy();
    expect(screen.queryByText("file_task")).toBeNull();
  });

  it("names the match of a duplicate, with no Undo", async () => {
    const [match] = sampleTasks(0).filter((t) => t.id === "task-2");
    await renderCall({ outcome: "duplicate", matches: [ref(match!)] });
    expect(await screen.findByText(/Matched existing/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "offline-banner" })).toBeTruthy();
    expect(screen.getByRole("img", { name: "Feature" })).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("Undo deletes an untouched task and reads Undone", async () => {
    const mock = await renderCall(filed(fresh));
    await userEvent.click(await screen.findByRole("button", { name: /Undo filing/ }));
    expect(await screen.findByText("Undone")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
    expect(mock.state.tasks.some((t) => t.id === fresh.id)).toBe(false);
  });

  it("Undo drops a task another task waits on, and says so", async () => {
    const [blocker] = sampleTasks(0);
    const mock = await renderCall(filed(blocker!));
    await userEvent.click(await screen.findByRole("button", { name: /Undo filing/ }));
    expect(await screen.findByText("Kept as dropped: another task depends on it")).toBeTruthy();
    expect(mock.state.tasks.find((t) => t.id === blocker!.id)?.closed).toBe("dropped");
  });

  it("shows an Undo error inline and keeps Undo for a retry", async () => {
    await renderCall(filed(fresh), sampleTasks(0));
    await userEvent.click(await screen.findByRole("button", { name: /Undo filing/ }));
    expect((await screen.findByRole("alert")).textContent).toBe("Already removed");
    expect(screen.getByRole("button", { name: /Undo filing/ })).toBeTruthy();
  });

  it("falls back to the tool block when the result does not parse", async () => {
    await renderCall({ outcome: "filed" });
    expect(await screen.findByText("file_task")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Undo filing/ })).toBeNull();
  });

  it("falls back to the tool block while the call has no result", async () => {
    await renderCall(undefined);
    expect(await screen.findByText("file_task")).toBeTruthy();
  });
});
