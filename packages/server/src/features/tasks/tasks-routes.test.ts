/**
 * The `/tasks` routes (tracker spec FR-T1–T8, AC-T1–T3) through the live server's composition:
 * derived state on every route, cycles refused, one taker per task, Delete and Undo-file rules,
 * and `requestId` replay.
 */
import {
  ApiErrorSchema,
  ListTasksResponseSchema,
  TaskResponseSchema,
  UndoFileTaskResponseSchema,
} from "@pi-canopy/shared/api/endpoints";
import type { TaskRow } from "@pi-canopy/shared/tasks/task";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { callApi } from "@/features/runs/testing/runs-server";
import { removeDir, tempDir } from "@/features/runs/tools/testing/temp-repo";
import { createRoot } from "@/features/threads/views/testing/composed-server";
import { createScriptedProvider } from "@/lib/durable/testing/scripted-provider";
import { failureResponse } from "./feature";
import {
  addProject,
  bootTasksServer,
  nextRequestId,
  type TasksServer,
} from "./testing/tasks-server";

let dir: string;
const open: TasksServer[] = [];

beforeEach(async () => {
  dir = await tempDir("pi-canopy-tasks-routes-");
});

afterEach(async () => {
  for (const booted of open.splice(0)) await booted.server.close();
  await removeDir(dir);
});

async function boot(): Promise<{ booted: TasksServer; projectId: string; repoPath: string }> {
  const booted = await bootTasksServer({ dir, provider: createScriptedProvider() });
  open.push(booted);
  const project = await addProject(booted, dir);
  return { booted, projectId: project.id, repoPath: project.repo.path };
}

async function createTask(booted: TasksServer, projectId: string, text: string): Promise<TaskRow> {
  const res = await callApi(booted, "POST", `/projects/${projectId}/tasks`, {
    requestId: nextRequestId(),
    text,
  });
  expect(res.status).toBe(201);
  return TaskResponseSchema.parse(res.json).task;
}

async function getTask(booted: TasksServer, id: string): Promise<TaskRow> {
  const res = await callApi(booted, "GET", `/tasks/${id}`);
  expect(res.status).toBe(200);
  return TaskResponseSchema.parse(res.json).task;
}

async function link(booted: TasksServer, id: string, blockerId: string) {
  return callApi(booted, "POST", `/tasks/${id}/blockers`, {
    requestId: nextRequestId(),
    blockerId,
  });
}

function errorCode(json: unknown): string {
  return ApiErrorSchema.parse(json).error.code;
}

describe("tasks routes", { timeout: 30_000 }, () => {
  it("creates a user task from text and derives its state on every route", async () => {
    const { booted, projectId } = await boot();
    const task = await createTask(booted, projectId, "Graph cards overlap\nAfter a resize.");
    expect(task).toMatchObject({
      projectId,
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
    const list = ListTasksResponseSchema.parse(
      (await callApi(booted, "GET", `/projects/${projectId}/tasks`)).json,
    );
    expect(list.tasks.map((t) => [t.id, t.state])).toEqual([[task.id, "ready"]]);
    expect((await getTask(booted, task.id)).state).toBe("ready");

    const patched = await callApi(booted, "PATCH", `/tasks/${task.id}`, {
      requestId: nextRequestId(),
      edit: { title: "Graph cards overlap after resize", kind: "bug", tags: ["UI Layout"] },
    });
    expect(patched.status).toBe(200);
    expect(TaskResponseSchema.parse(patched.json).task).toMatchObject({
      title: "Graph cards overlap after resize",
      slug: "graph-cards-overlap",
      kind: "bug",
      tags: ["ui-layout"],
      state: "ready",
    });

    const closed = await callApi(booted, "POST", `/tasks/${task.id}/close`, {
      requestId: nextRequestId(),
      closed: "done",
    });
    expect(TaskResponseSchema.parse(closed.json).task.state).toBe("done");
    const reopened = await callApi(booted, "POST", `/tasks/${task.id}/reopen`, {
      requestId: nextRequestId(),
    });
    expect(TaskResponseSchema.parse(reopened.json).task.state).toBe("ready");

    expect((await callApi(booted, "GET", "/tasks/nope")).status).toBe(404);
    const missingProject = await callApi(booted, "POST", "/projects/nope/tasks", {
      requestId: nextRequestId(),
      text: "x",
    });
    expect(missingProject.status).toBe(404);
  });

  it("round-trips priority through create, PATCH set, change and clear (SP-25–SP-27)", async () => {
    const { booted, projectId } = await boot();
    const plain = await createTask(booted, projectId, "No priority yet");
    expect(plain).not.toHaveProperty("priority");

    const res = await callApi(booted, "POST", `/projects/${projectId}/tasks`, {
      requestId: nextRequestId(),
      text: "Login is broken",
      priority: "urgent",
    });
    expect(res.status).toBe(201);
    const urgent = TaskResponseSchema.parse(res.json).task;
    expect(urgent.priority).toBe("urgent");

    const patch = async (id: string, edit: Record<string, unknown>) => {
      const out = await callApi(booted, "PATCH", `/tasks/${id}`, {
        requestId: nextRequestId(),
        edit,
      });
      expect(out.status).toBe(200);
      return TaskResponseSchema.parse(out.json).task;
    };
    expect((await patch(plain.id, { priority: "low" })).priority).toBe("low");
    expect((await patch(plain.id, { priority: "high" })).priority).toBe("high");
    // An edit without priority keeps it.
    expect((await patch(plain.id, { body: "More detail" })).priority).toBe("high");
    expect(await patch(plain.id, { priority: null })).not.toHaveProperty("priority");
    expect((await getTask(booted, urgent.id)).priority).toBe("urgent");

    const bad = await callApi(booted, "PATCH", `/tasks/${plain.id}`, {
      requestId: nextRequestId(),
      edit: { priority: "critical" },
    });
    expect(bad.status).toBe(400);

    // Stored rows without priority still load after a restart.
    await booted.server.close();
    open.splice(open.indexOf(booted), 1);
    const again = await bootTasksServer({ dir, provider: createScriptedProvider() });
    open.push(again);
    const list = ListTasksResponseSchema.parse(
      (await callApi(again, "GET", `/projects/${projectId}/tasks`)).json,
    );
    expect(list.tasks.map((t) => [t.title, t.priority])).toEqual(
      expect.arrayContaining([
        ["No priority yet", undefined],
        ["Login is broken", "urgent"],
      ]),
    );
  });

  it("loads stored tasks after a restart", async () => {
    const { booted, projectId } = await boot();
    const a = await createTask(booted, projectId, "Survives a restart");
    const b = await createTask(booted, projectId, "Blocks it");
    await link(booted, a.id, b.id);
    await booted.server.close();
    open.splice(open.indexOf(booted), 1);

    const again = await bootTasksServer({ dir, provider: createScriptedProvider() });
    open.push(again);
    const list = ListTasksResponseSchema.parse(
      (await callApi(again, "GET", `/projects/${projectId}/tasks`)).json,
    );
    expect(list.tasks.map((t) => [t.slug, t.state, t.unblocks])).toEqual([
      ["survives-a-restart", "waiting", 0],
      ["blocks-it", "ready", 1],
    ]);
  });

  it("replays a write by requestId and returns the same task", async () => {
    const { booted, projectId } = await boot();
    const requestId = nextRequestId();
    const body = { requestId, text: "Login button is grey" };
    const first = await callApi(booted, "POST", `/projects/${projectId}/tasks`, body);
    const second = await callApi(booted, "POST", `/projects/${projectId}/tasks`, body);
    expect(TaskResponseSchema.parse(second.json).task.id).toBe(
      TaskResponseSchema.parse(first.json).task.id,
    );
    const list = ListTasksResponseSchema.parse(
      (await callApi(booted, "GET", `/projects/${projectId}/tasks`)).json,
    );
    expect(list.tasks).toHaveLength(1);

    // A replayed close after a later reopen returns the task as it is now, not a second close.
    const task = list.tasks[0]!;
    const close = { requestId: nextRequestId(), closed: "dropped" };
    await callApi(booted, "POST", `/tasks/${task.id}/close`, close);
    await callApi(booted, "POST", `/tasks/${task.id}/reopen`, { requestId: nextRequestId() });
    const replayed = await callApi(booted, "POST", `/tasks/${task.id}/close`, close);
    expect(TaskResponseSchema.parse(replayed.json).task.state).toBe("ready");
  });

  it("derives waiting and unblocks from blockers, and refuses direct and transitive cycles (AC-T2)", async () => {
    const { booted, projectId } = await boot();
    const a = await createTask(booted, projectId, "Task a");
    const b = await createTask(booted, projectId, "Task b");
    const c = await createTask(booted, projectId, "Task c");

    const linked = await link(booted, a.id, b.id);
    expect(linked.status).toBe(200);
    expect(TaskResponseSchema.parse(linked.json).task).toMatchObject({
      blockedBy: [b.id],
      state: "waiting",
    });
    expect((await getTask(booted, b.id)).unblocks).toBe(1);

    const direct = await link(booted, b.id, a.id);
    expect(direct.status).toBe(409);
    expect(errorCode(direct.json)).toBe("cycle");
    expect(ApiErrorSchema.parse(direct.json).error.message).toContain("task-b");

    expect((await link(booted, b.id, c.id)).status).toBe(200);
    const transitive = await link(booted, c.id, a.id);
    expect(transitive.status).toBe(409);
    expect(errorCode(transitive.json)).toBe("cycle");
    expect((await link(booted, a.id, a.id)).status).toBe(409);

    // Closing c as Done frees b; b still blocks a.
    await callApi(booted, "POST", `/tasks/${c.id}/close`, {
      requestId: nextRequestId(),
      closed: "done",
    });
    expect((await getTask(booted, b.id)).state).toBe("ready");
    expect((await getTask(booted, a.id)).state).toBe("waiting");
    // A Dropped blocker still blocks (FR-T2).
    await callApi(booted, "POST", `/tasks/${b.id}/close`, {
      requestId: nextRequestId(),
      closed: "dropped",
    });
    expect((await getTask(booted, a.id)).state).toBe("waiting");

    const removed = await callApi(booted, "DELETE", `/tasks/${a.id}/blockers/${b.id}`, {
      requestId: nextRequestId(),
    });
    expect(TaskResponseSchema.parse(removed.json).task).toMatchObject({
      blockedBy: [],
      state: "ready",
    });
  });

  it("lets one thread take a task; a second take is task_taken (AC-T3)", async () => {
    const { booted, projectId, repoPath } = await boot();
    const project = { id: projectId, repo: { path: repoPath } };
    const first = await createRoot(booted, project);
    const second = await createRoot(booted, project);
    const task = await createTask(booted, projectId, "Fix the login flow");
    const service = booted.tasks.service();

    const taken = await service.takeTask({ taskId: task.id, threadId: first });
    expect(taken).toMatchObject({ kind: "ok", task: { takenBy: first, threads: [first] } });
    expect((await getTask(booted, task.id)).state).toBe("taken");
    await expect(service.takeTask({ taskId: task.id, threadId: first })).resolves.toMatchObject({
      kind: "ok",
    });

    const again = await service.takeTask({ taskId: task.id, threadId: second });
    if (again.kind !== "error") throw new Error("expected task_taken");
    expect(again.code).toBe("task_taken");
    expect(again.message).toContain(first);
    const res = failureResponse(again);
    expect(res.status).toBe(409);
    expect(errorCode(await res.json())).toBe("task_taken");
  });

  it("refuses Delete of a taken or referenced task, and Undo-file drops it instead", async () => {
    const { booted, projectId, repoPath } = await boot();
    const plain = await createTask(booted, projectId, "Plain task");
    const blocker = await createTask(booted, projectId, "Blocking task");
    const waiter = await createTask(booted, projectId, "Waiting task");
    const taken = await createTask(booted, projectId, "Taken task");
    await link(booted, waiter.id, blocker.id);
    const thread = await createRoot(booted, { id: projectId, repo: { path: repoPath } });
    await booted.tasks.service().takeTask({ taskId: taken.id, threadId: thread });

    for (const id of [blocker.id, taken.id]) {
      const refused = await callApi(booted, "DELETE", `/tasks/${id}`, {
        requestId: nextRequestId(),
      });
      expect(refused.status).toBe(409);
      expect(errorCode(refused.json)).toBe("task_referenced");
    }

    const requestId = nextRequestId();
    const deleted = await callApi(booted, "DELETE", `/tasks/${plain.id}`, { requestId });
    expect(deleted.json).toEqual({ ok: true });
    expect((await callApi(booted, "DELETE", `/tasks/${plain.id}`, { requestId })).status).toBe(200);
    expect((await callApi(booted, "GET", `/tasks/${plain.id}`)).status).toBe(404);

    const undoWaiter = await callApi(booted, "POST", `/tasks/${waiter.id}/undo-file`, {
      requestId: nextRequestId(),
    });
    expect(UndoFileTaskResponseSchema.parse(undoWaiter.json).outcome).toBe("deleted");
    // The waiter is gone, so the blocker is no longer referenced: Undo deletes it too.
    const undoBlocker = await callApi(booted, "POST", `/tasks/${blocker.id}/undo-file`, {
      requestId: nextRequestId(),
    });
    expect(UndoFileTaskResponseSchema.parse(undoBlocker.json).outcome).toBe("deleted");
    const undoTaken = await callApi(booted, "POST", `/tasks/${taken.id}/undo-file`, {
      requestId: nextRequestId(),
    });
    expect(UndoFileTaskResponseSchema.parse(undoTaken.json).outcome).toBe("dropped");
    expect((await getTask(booted, taken.id)).state).toBe("dropped");

    const list = ListTasksResponseSchema.parse(
      (await callApi(booted, "GET", `/projects/${projectId}/tasks`)).json,
    );
    expect(list.tasks.map((t) => t.id)).toEqual([taken.id]);
  });
});
