/**
 * The `/tasks` routes (tracker spec FR-T1–T8, AC-T1–T3) over HTTP on the fake harness: derived state
 * on every route, cycles refused, one taker per task, Delete and Undo-file rules, `requestId`
 * replay, and tasks that survive a restart.
 */
import { join } from "node:path";
import { ApiErrorSchema } from "@pi-canopy/shared/errors";
import {
  ListTasksResponseSchema,
  TaskResponseSchema,
  UndoFileTaskResponseSchema,
} from "@pi-canopy/shared/tasks/task-requests";
import type { TaskRow } from "@pi-canopy/shared/tasks/task";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "@/lib/git/testing/temp-repo";
import { bootTasks, nextRequestId, startThread, type TasksTestServer } from "../testing";

let dir: string;
let repo: TempRepo;
const open: TasksTestServer[] = [];

beforeEach(async () => {
  dir = await tempDir("pi-canopy-tasks-routes-");
  repo = await createTempRepo(join(dir, "work", "repo"));
  await repo.write("README.md", "one\n");
  repo.commit("first");
});

afterEach(async () => {
  for (const app of open.splice(0)) await app.server.close();
  await removeDir(dir);
});

async function boot(): Promise<TasksTestServer> {
  const app = await bootTasks({ dir, repoPath: repo.path });
  open.push(app);
  return app;
}

async function createTask(app: TasksTestServer, text: string): Promise<TaskRow> {
  const res = await app.call("POST", `/projects/${app.projectId}/tasks`, {
    requestId: nextRequestId(),
    text,
  });
  expect(res.status).toBe(200);
  return TaskResponseSchema.parse(res.json).task;
}

async function getTask(app: TasksTestServer, id: string): Promise<TaskRow> {
  const res = await app.call("GET", `/tasks/${id}`);
  expect(res.status).toBe(200);
  return TaskResponseSchema.parse(res.json).task;
}

const link = (app: TasksTestServer, id: string, blockerId: string) =>
  app.call("POST", `/tasks/${id}/blockers`, { requestId: nextRequestId(), blockerId });

const errorCode = (json: unknown): string => ApiErrorSchema.parse(json).error.code;

const list = async (app: TasksTestServer) =>
  ListTasksResponseSchema.parse((await app.call("GET", `/projects/${app.projectId}/tasks`)).json)
    .tasks;

describe("tasks routes", () => {
  it("creates a user task from text and derives its state on every route", async () => {
    const app = await boot();
    const task = await createTask(app, "Graph cards overlap\nAfter a resize.");
    expect(task).toMatchObject({
      projectId: app.projectId,
      slug: "graph-cards-overlap",
      title: "Graph cards overlap",
      body: "Graph cards overlap\nAfter a resize.",
      kind: "question",
      filedBy: { kind: "user" },
      takenBy: null,
      closed: null,
      state: "ready",
      unblocks: 0,
    });
    expect((await list(app)).map((t) => [t.id, t.state])).toEqual([[task.id, "ready"]]);

    const patched = await app.call("PATCH", `/tasks/${task.id}`, {
      requestId: nextRequestId(),
      edit: { title: "Graph cards overlap after resize", kind: "bug", tags: ["UI Layout"] },
    });
    expect(patched.status).toBe(200);
    expect(TaskResponseSchema.parse(patched.json).task).toMatchObject({
      title: "Graph cards overlap after resize",
      slug: "graph-cards-overlap",
      kind: "bug",
      tags: ["ui-layout"],
    });

    const closed = await app.call("POST", `/tasks/${task.id}/close`, {
      requestId: nextRequestId(),
      closed: "done",
    });
    expect(TaskResponseSchema.parse(closed.json).task.state).toBe("done");
    const reopened = await app.call("POST", `/tasks/${task.id}/reopen`, {
      requestId: nextRequestId(),
    });
    expect(TaskResponseSchema.parse(reopened.json).task.state).toBe("ready");

    expect((await app.call("GET", "/tasks/nope")).status).toBe(404);
    const missingProject = await app.call("POST", "/projects/nope/tasks", {
      requestId: nextRequestId(),
      text: "x",
    });
    expect(missingProject.status).toBe(404);
    expect((await app.call("GET", "/projects/nope/tasks")).status).toBe(404);
  });

  it("round-trips priority through create, PATCH set, change and clear", async () => {
    const app = await boot();
    const plain = await createTask(app, "No priority yet");
    expect(plain).not.toHaveProperty("priority");
    const res = await app.call("POST", `/projects/${app.projectId}/tasks`, {
      requestId: nextRequestId(),
      text: "Login is broken",
      priority: "urgent",
    });
    expect(TaskResponseSchema.parse(res.json).task.priority).toBe("urgent");

    const patch = async (id: string, edit: Record<string, unknown>) => {
      const out = await app.call("PATCH", `/tasks/${id}`, { requestId: nextRequestId(), edit });
      expect(out.status).toBe(200);
      return TaskResponseSchema.parse(out.json).task;
    };
    expect((await patch(plain.id, { priority: "low" })).priority).toBe("low");
    expect((await patch(plain.id, { body: "More detail" })).priority).toBe("low");
    expect(await patch(plain.id, { priority: null })).not.toHaveProperty("priority");

    const bad = await app.call("PATCH", `/tasks/${plain.id}`, {
      requestId: nextRequestId(),
      edit: { priority: "critical" },
    });
    expect(bad.status).toBe(400);
  });

  it("loads stored tasks after a restart", async () => {
    const app = await boot();
    const a = await createTask(app, "Survives a restart");
    const b = await createTask(app, "Blocks it");
    await link(app, a.id, b.id);
    await app.server.close();
    open.splice(open.indexOf(app), 1);

    const again = await boot();
    expect(again.projectId).toBe(app.projectId);
    expect((await list(again)).map((t) => [t.slug, t.state, t.unblocks])).toEqual([
      ["survives-a-restart", "waiting", 0],
      ["blocks-it", "ready", 1],
    ]);
  });

  it("replays a write by requestId and returns the same task", async () => {
    const app = await boot();
    const body = { requestId: nextRequestId(), text: "Login button is grey" };
    const path = `/projects/${app.projectId}/tasks`;
    const first = await app.call("POST", path, body);
    const second = await app.call("POST", path, body);
    expect(TaskResponseSchema.parse(second.json).task.id).toBe(
      TaskResponseSchema.parse(first.json).task.id,
    );
    const tasks = await list(app);
    expect(tasks).toHaveLength(1);

    // A replayed close after a later reopen returns the task as it is now, not a second close.
    const task = tasks[0]!;
    const close = { requestId: nextRequestId(), closed: "dropped" };
    await app.call("POST", `/tasks/${task.id}/close`, close);
    await app.call("POST", `/tasks/${task.id}/reopen`, { requestId: nextRequestId() });
    const replayed = await app.call("POST", `/tasks/${task.id}/close`, close);
    expect(TaskResponseSchema.parse(replayed.json).task.state).toBe("ready");
  });

  it("derives waiting and unblocks from blockers, and refuses direct and transitive cycles", async () => {
    const app = await boot();
    const a = await createTask(app, "Task a");
    const b = await createTask(app, "Task b");
    const c = await createTask(app, "Task c");

    const linked = await link(app, a.id, b.id);
    expect(linked.status).toBe(200);
    expect(TaskResponseSchema.parse(linked.json).task).toMatchObject({
      blockedBy: [b.id],
      state: "waiting",
    });
    expect((await getTask(app, b.id)).unblocks).toBe(1);

    const direct = await link(app, b.id, a.id);
    expect(direct.status).toBe(409);
    expect(errorCode(direct.json)).toBe("cycle");
    expect(ApiErrorSchema.parse(direct.json).error.message).toContain("task-b");

    expect((await link(app, b.id, c.id)).status).toBe(200);
    const transitive = await link(app, c.id, a.id);
    expect(transitive.status).toBe(409);
    expect(errorCode(transitive.json)).toBe("cycle");
    expect((await link(app, a.id, a.id)).status).toBe(409);

    await app.call("POST", `/tasks/${c.id}/close`, { requestId: nextRequestId(), closed: "done" });
    expect((await getTask(app, b.id)).state).toBe("ready");
    expect((await getTask(app, a.id)).state).toBe("waiting");
    // A Dropped blocker still blocks (FR-T2).
    await app.call("POST", `/tasks/${b.id}/close`, {
      requestId: nextRequestId(),
      closed: "dropped",
    });
    expect((await getTask(app, a.id)).state).toBe("waiting");

    const removed = await app.call("DELETE", `/tasks/${a.id}/blockers/${b.id}`, {
      requestId: nextRequestId(),
    });
    expect(TaskResponseSchema.parse(removed.json).task).toMatchObject({
      blockedBy: [],
      state: "ready",
    });
  });

  it("lets one thread take a task; a second take is task_taken", async () => {
    const app = await boot();
    const first = await startThread({ app });
    const second = await startThread({ app });
    const task = await createTask(app, "Fix the login flow");
    const service = app.tasks.service();

    const taken = service.takeTask({ taskId: task.id, threadId: first });
    expect(taken).toMatchObject({ kind: "ok", task: { takenBy: first, threads: [first] } });
    expect((await getTask(app, task.id)).state).toBe("taken");
    expect(service.takeTask({ taskId: task.id, threadId: first }).kind).toBe("ok");

    const again = service.takeTask({ taskId: task.id, threadId: second });
    if (again.kind !== "error") throw new Error("expected task_taken");
    expect(again.code).toBe("task_taken");
    expect(again.message).toContain(first);
    expect(service.takeTask({ taskId: task.id, threadId: "no-such-thread" })).toMatchObject({
      kind: "error",
    });
  });

  it("keeps listing a task whose thread is gone", async () => {
    const app = await boot();
    const task = await createTask(app, "Orphan after delete");
    const threadId = await startThread({ app });
    app.tasks.service().takeTask({ taskId: task.id, threadId });
    const records = app.trees.parts().records;
    const thread = records.getThread(threadId);
    if (thread === undefined) throw new Error("no thread");
    records.deleteThreads({ treeId: thread.treeId, ids: [thread.id] });
    expect(records.getThread(threadId)).toBeUndefined();
    expect((await list(app)).map((t) => t.id)).toEqual([task.id]);
  });

  it("refuses Delete of a taken or referenced task, and Undo-file drops it instead", async () => {
    const app = await boot();
    const plain = await createTask(app, "Plain task");
    const blocker = await createTask(app, "Blocking task");
    const waiter = await createTask(app, "Waiting task");
    const taken = await createTask(app, "Taken task");
    await link(app, waiter.id, blocker.id);
    const thread = await startThread({ app });
    app.tasks.service().takeTask({ taskId: taken.id, threadId: thread });

    for (const id of [blocker.id, taken.id]) {
      const refused = await app.call("DELETE", `/tasks/${id}`, { requestId: nextRequestId() });
      expect(refused.status).toBe(409);
      expect(errorCode(refused.json)).toBe("task_referenced");
    }

    const requestId = nextRequestId();
    const deleted = await app.call("DELETE", `/tasks/${plain.id}`, { requestId });
    expect(deleted.json).toEqual({ ok: true });
    expect((await app.call("DELETE", `/tasks/${plain.id}`, { requestId })).status).toBe(200);
    expect((await app.call("GET", `/tasks/${plain.id}`)).status).toBe(404);

    const undo = async (id: string) =>
      UndoFileTaskResponseSchema.parse(
        (await app.call("POST", `/tasks/${id}/undo-file`, { requestId: nextRequestId() })).json,
      ).outcome;
    expect(await undo(waiter.id)).toBe("deleted");
    // The waiter is gone, so the blocker is no longer referenced: Undo deletes it too.
    expect(await undo(blocker.id)).toBe("deleted");
    expect(await undo(taken.id)).toBe("dropped");
    expect((await getTask(app, taken.id)).state).toBe("dropped");
    expect((await list(app)).map((t) => t.id)).toEqual([taken.id]);
  });
});
