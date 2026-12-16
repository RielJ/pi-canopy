import { filterTaskRows } from "@/features/tasks/task-filter";
import { contractRequest } from "@/lib/api/client";
import { apiErrorCode } from "@/lib/api/errors";
import type { TasksPatchMessage } from "@pi-canopy/shared/contract/sync/sync";
import type { Task } from "@pi-canopy/shared/contract/tasks/task";
import { setupServer, type SetupServer } from "msw/node";
import { afterEach, describe, expect, it } from "vitest";
import { sampleTasks } from "../fixtures";
import { MOCK_PROJECT_ID } from "../projects-mock";
import { createTasksMock, Refusal, tasksMockState, tasksResetMessage } from "../tasks-mock";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

const P = MOCK_PROJECT_ID;

function start(tasks: readonly Task[] = sampleTasks(0)) {
  const state = tasksMockState({ tasks });
  const pushed: TasksPatchMessage[] = [];
  const mock = createTasksMock({
    state,
    wait: async () => {},
    push: (message) => pushed.push(message),
    now: () => 1_000,
  });
  server = setupServer(...mock.handlers);
  server.listen({ onUnhandledFrame: "error" });
  return { state, pushed, mock };
}

async function failure(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected the request to fail");
}

const rows = async () => (await contractRequest("listTasks", { params: { id: P } })).tasks;
const ids = (list: readonly { id: string }[]) => list.map((t) => t.id);

describe("tasks mock: list", () => {
  it("serves every row with derived state and unblocks", async () => {
    start();
    const list = await rows();
    expect(list.map((t) => [t.id, t.state, t.unblocks])).toEqual([
      ["task-1", "ready", 2],
      ["task-2", "waiting", 0],
      ["task-3", "waiting", 0],
      ["task-4", "taken", 1],
      ["task-5", "done", 0],
      ["task-6", "dropped", 0],
    ]);
    expect(new Set(list.map((t) => t.kind))).toEqual(new Set(["bug", "question", "feature"]));
  });

  it("filters by state, kind and q", async () => {
    start();
    const list = await rows();
    expect(ids(filterTaskRows(list, { states: new Set(["waiting"]) }))).toEqual([
      "task-2",
      "task-3",
    ]);
    expect(ids(filterTaskRows(list, { kinds: new Set(["bug"]) }))).toEqual(["task-1", "task-4"]);
    // q matches title, slug, tags and body, case-insensitively.
    expect(ids(filterTaskRows(list, { q: "SYNC" }))).toEqual(["task-1", "task-2"]);
    expect(ids(filterTaskRows(list, { q: "which-router" }))).toEqual(["task-6"]);
    expect(ids(filterTaskRows(list, { q: "unlock it" }))).toEqual(["task-1"]);
    expect(
      ids(filterTaskRows(list, { states: new Set(["ready", "taken"]), kinds: new Set(["bug"]) })),
    ).toEqual(["task-1", "task-4"]);
  });

  it("answers 404 for an unknown task", async () => {
    start();
    expect(
      apiErrorCode(await failure(contractRequest("getTask", { params: { id: "nope" } }))),
    ).toBe("not_found");
  });
});

describe("tasks mock: writes", () => {
  it("creates a question titled by the first line, with a unique slug", async () => {
    const { pushed } = start();
    const { task } = await contractRequest("createTask", {
      params: { id: P },
      body: { text: "\n  Which router: TanStack or React Router?  \nMore detail." },
    });
    expect(task).toMatchObject({
      title: "Which router: TanStack or React Router?",
      slug: "which-router-tanstack-or-react-router",
      kind: "question",
      state: "ready",
      // The request schema trims the text.
      body: "Which router: TanStack or React Router?  \nMore detail.",
      filedBy: { kind: "user" },
    });
    expect(pushed).toEqual([
      { type: "tasks.patch", projectId: P, reset: false, upsert: [task], removeIds: [] },
    ]);
  });

  it("replays a write by requestId without a second change", async () => {
    const { state, pushed } = start();
    const first = await contractRequest("createTask", {
      params: { id: P },
      body: { text: "Same click twice" },
      requestId: "r-1",
    });
    const again = await contractRequest("createTask", {
      params: { id: P },
      body: { text: "Same click twice" },
      requestId: "r-1",
    });
    expect(again).toEqual(first);
    expect(state.tasks.filter((t) => t.title === "Same click twice")).toHaveLength(1);
    expect(pushed).toHaveLength(1);
  });

  it("patches fields and keeps the slug", async () => {
    start();
    const { task } = await contractRequest("patchTask", {
      params: { id: "task-2" },
      body: { edit: { title: "Offline banner while reconnecting", tags: ["UI"] } },
    });
    expect(task).toMatchObject({
      slug: "offline-banner",
      title: "Offline banner while reconnecting",
      tags: ["ui"],
    });
  });

  it("adds and removes blockers, refusing a cycle with its slugs", async () => {
    const { pushed } = start();
    const added = await contractRequest("addTaskBlocker", {
      params: { id: "task-5" },
      body: { blockerId: "task-2" },
    });
    expect(added.task.blockedBy).toEqual(["task-2"]);

    // task-2 waits on task-1, so task-1 waiting on task-2 closes a cycle.
    const error = await failure(
      contractRequest("addTaskBlocker", {
        params: { id: "task-1" },
        body: { blockerId: "task-2" },
      }),
    );
    expect(apiErrorCode(error)).toBe("cycle");
    expect(String(error)).toContain("sync-socket-drops-on-resume");
    expect(pushed).toHaveLength(1);

    const removed = await contractRequest("removeTaskBlocker", {
      params: { id: "task-2", blockerId: "task-1" },
      body: {},
    });
    expect(removed.task).toMatchObject({ blockedBy: [], state: "ready" });
  });

  it("closes, reopens, and refuses to delete a referenced task", async () => {
    start();
    const closed = await contractRequest("closeTask", {
      params: { id: "task-4" },
      body: { closed: "done" },
    });
    // Closing a taken task keeps its thread.
    expect(closed.task).toMatchObject({ state: "done", takenBy: "t-auth" });
    const reopened = await contractRequest("reopenTask", { params: { id: "task-4" }, body: {} });
    expect(reopened.task.state).toBe("taken");

    // task-4 was taken; task-1 is in other tasks' blockedBy.
    for (const id of ["task-4", "task-1"]) {
      const error = await failure(contractRequest("deleteTask", { params: { id }, body: {} }));
      expect(apiErrorCode(error)).toBe("task_referenced");
    }
    expect(await contractRequest("deleteTask", { params: { id: "task-6" }, body: {} })).toEqual({
      ok: true,
    });
    expect(ids(await rows())).not.toContain("task-6");
  });

  it("undo-file deletes an untouched task and drops a referenced one", async () => {
    const { pushed, state } = start();
    expect(await contractRequest("undoFileTask", { params: { id: "task-3" }, body: {} })).toEqual({
      outcome: "deleted",
    });
    // task-3 is gone: task-1 now unblocks one task, not two, and task-4 none.
    expect(pushed.at(-1)?.removeIds).toEqual(["task-3"]);
    expect(pushed.at(-1)?.upsert.map((t) => [t.id, t.unblocks])).toEqual([
      ["task-1", 1],
      ["task-4", 0],
    ]);

    expect(await contractRequest("undoFileTask", { params: { id: "task-1" }, body: {} })).toEqual({
      outcome: "dropped",
    });
    expect(state.tasks.find((t) => t.id === "task-1")?.closed).toBe("dropped");
  });

  it("sends the rows whose state or unblocks changed with the written row", async () => {
    const { pushed } = start();
    await contractRequest("closeTask", { params: { id: "task-1" }, body: { closed: "done" } });
    const [patch] = pushed;
    // task-1 closed; task-2 stops waiting, task-3 still waits on task-4. They are still open, so
    // task-1 unblocks 2.
    expect(patch?.upsert.map((t) => [t.id, t.state, t.unblocks])).toEqual([
      ["task-1", "done", 2],
      ["task-2", "ready", 0],
    ]);
  });
});

describe("tasks mock: take and topic", () => {
  it("refuses a second take with task_taken", () => {
    const { mock } = start();
    const taken = mock.take("task-1", "t-router");
    expect(taken instanceof Refusal ? null : taken.task).toMatchObject({
      state: "taken",
      takenBy: "t-router",
      threads: ["t-router"],
    });
    const second = mock.take("task-1", "t-msw");
    expect(second instanceof Refusal ? second.error : null).toMatchObject({
      status: 409,
      code: "task_taken",
    });
  });

  it("refuses a closed task with conflict and another project's task with not_found", () => {
    const { mock } = start();
    const closed = mock.take("task-5", "t-router");
    expect(closed instanceof Refusal ? closed.error : null).toMatchObject({
      status: 409,
      code: "conflict",
    });
    const elsewhere = mock.take("task-1", "t-router", "p-ship");
    expect(elsewhere instanceof Refusal ? elsewhere.error : null).toMatchObject({
      status: 404,
      code: "not_found",
    });
  });

  it("opens the topic with a reset of the project's rows only", () => {
    const { state } = start([
      ...sampleTasks(0),
      { ...sampleTasks(0)[0]!, id: "other", projectId: "p-ship" },
    ]);
    const reset = tasksResetMessage(state, P);
    expect(reset).toMatchObject({ type: "tasks.patch", projectId: P, reset: true, removeIds: [] });
    expect(ids(reset.upsert)).not.toContain("other");
    expect(reset.upsert).toHaveLength(6);
  });
});
