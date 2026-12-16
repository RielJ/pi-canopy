import { SyncProvider } from "@/features/sync/sync-provider";
import { contractRequest } from "@/lib/api/client";
import { sampleTasks } from "@/mocks/fixtures";
import { createMockApi } from "@/mocks/handlers";
import { MOCK_PROJECT_ID } from "@/mocks/projects-mock";
import type { TaskRow } from "@pi-canopy/shared/contract/tasks/task";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { setupServer, type SetupServer } from "msw/node";
import { afterEach, describe, expect, it } from "vitest";
import { applyTasksPatch, useTasks } from "../queries";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

const row = (id: string, title = id): TaskRow => ({
  ...sampleTasks(0)[0]!,
  id,
  title,
  state: "ready",
  unblocks: 0,
});

describe("applyTasksPatch", () => {
  it("replaces on reset, upserts in place, appends new rows and removes", () => {
    const before = { tasks: [row("a"), row("b"), row("c")] };
    expect(applyTasksPatch(before, { reset: true, upsert: [row("z")], removeIds: [] })).toEqual({
      tasks: [row("z")],
    });
    expect(
      applyTasksPatch(before, {
        reset: false,
        upsert: [row("d"), row("b", "B")],
        removeIds: ["a"],
      }).tasks.map((t) => t.title),
    ).toEqual(["B", "c", "d"]);
    expect(applyTasksPatch(undefined, { reset: false, upsert: [row("a")], removeIds: [] })).toEqual(
      { tasks: [row("a")] },
    );
  });
});

function Titles() {
  const tasks = useTasks(MOCK_PROJECT_ID);
  return (
    <ul aria-label="tasks">
      {tasks.data?.map((task) => (
        <li key={task.id}>{`${task.slug}:${task.state}`}</li>
      ))}
    </ul>
  );
}

describe("useTasks", () => {
  it("lists the project's tasks and follows tasks.patch without a refetch", async () => {
    const mock = createMockApi({ signedIn: true, tasks: sampleTasks(0) });
    server = setupServer(...mock.handlers);
    server.listen({ onUnhandledFrame: "error" });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { staleTime: Number.POSITIVE_INFINITY } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <SyncProvider>
          <Titles />
        </SyncProvider>
      </QueryClientProvider>,
    );
    expect(await screen.findByText("offline-banner:waiting")).toBeTruthy();
    await waitFor(() => expect(mock.state.sockets[0]?.tasksTopics.has(MOCK_PROJECT_ID)).toBe(true));

    // Closing the blocker makes both waiting tasks ready through the topic alone.
    await contractRequest("closeTask", { params: { id: "task-1" }, body: { closed: "done" } });
    expect(await screen.findByText("offline-banner:ready")).toBeTruthy();
    expect(screen.getByText("sync-socket-drops-on-resume:done")).toBeTruthy();

    await contractRequest("createTask", {
      params: { id: MOCK_PROJECT_ID },
      body: { text: "New one" },
    });
    expect(await screen.findByText("new-one:ready")).toBeTruthy();
  });
});
