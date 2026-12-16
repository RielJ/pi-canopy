/**
 * The task list comes from two sources: the list request and the `tasks` topic. A reply the
 * server read before a write can arrive after that write's patch.
 */
import { sampleTasks } from "@/mocks/fixtures";
import type { ListTasksResponse } from "@pi-canopy/shared/contract/tasks/task-requests";
import type { TasksPatchMessage } from "@pi-canopy/shared/contract/sync/sync";
import type { TaskRow } from "@pi-canopy/shared/contract/tasks/task";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

type Patch = Pick<TasksPatchMessage, "reset" | "upsert" | "removeIds">;
const wire: {
  listeners: ((patch: Patch) => void)[];
  reply?: (body: ListTasksResponse) => void;
} = { listeners: [] };

vi.mock("@/features/sync/sync-provider", () => ({
  useSyncClient: () => ({
    subscribeTasks: (_projectId: string, onPatch: (patch: Patch) => void) => {
      wire.listeners.push(onPatch);
      return () => {};
    },
  }),
}));
vi.mock("@/lib/api/client", () => ({
  contractRequest: () =>
    new Promise((resolve) => {
      wire.reply = resolve;
    }),
}));

const { useTasks } = await import("../queries");

beforeEach(() => {
  wire.listeners = [];
  wire.reply = undefined;
});

function States() {
  const tasks = useTasks("p1");
  return (
    <p aria-label="state" data-fetching={tasks.isFetching}>
      {tasks.data?.map((task) => `${task.id}:${task.state}`).join(",") ?? "loading"}
    </p>
  );
}

const [sample] = sampleTasks(0);
if (sample === undefined) throw new Error("no sample task");
const ready: TaskRow = { ...sample, id: "t1", state: "ready", unblocks: 0 };
const done: TaskRow = { ...ready, state: "done" };
/** The topic hands one message object to every subscriber. */
const push = (patch: Patch) => act(() => wire.listeners.forEach((listener) => listener(patch)));

it("a list reply older than a tasks.patch does not undo the patch", async () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <States />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(wire.reply).toBeDefined());
  // The server read the list (t1 ready), then the task closed and the topic sent the new row.
  push({ reset: false, upsert: [done], removeIds: [] });
  await waitFor(() => expect(screen.getByLabelText("state").textContent).toBe("t1:done"));
  // The list reply, read before the close, arrives last.
  await act(async () => wire.reply?.({ tasks: [ready] }));
  await waitFor(() => expect(screen.getByLabelText("state").dataset.fetching).toBe("false"));
  expect(screen.getByLabelText("state").textContent).toBe("t1:done");
});

it("several mounted lists apply one patch once", async () => {
  const queryClient = new QueryClient();
  const set = vi.spyOn(queryClient, "setQueryData");
  render(
    <QueryClientProvider client={queryClient}>
      <States />
      <States />
      <States />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(wire.listeners).toHaveLength(3));
  await act(async () => wire.reply?.({ tasks: [ready] }));
  set.mockClear();
  push({ reset: false, upsert: [done], removeIds: [] });
  await waitFor(() =>
    expect(screen.getAllByLabelText("state").map((each) => each.textContent)).toEqual([
      "t1:done",
      "t1:done",
      "t1:done",
    ]),
  );
  expect(set).toHaveBeenCalledTimes(1);
});
