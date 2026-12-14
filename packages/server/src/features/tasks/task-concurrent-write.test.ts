/**
 * A task write from another feature's commit (a thread going Done, a tree closing, a graft) can
 * land between a task-service read and its write. The service must not put the task it read
 * before that commit back over it.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { TaskResponseSchema } from "@pi-canopy/shared/api/endpoints";
import type { Task } from "@pi-canopy/shared/tasks/task";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { callApi } from "@/features/runs/testing/runs-server";
import { removeDir, tempDir } from "@/features/runs/tools/testing/temp-repo";
import { createScriptedProvider } from "@/lib/durable/testing/scripted-provider";
import { TaskDocs } from "./task-docs";
import { createTaskService } from "./task-service";
import {
  addProject,
  bootTasksServer,
  nextRequestId,
  type TasksServer,
} from "./testing/tasks-server";

let dir: string;
let booted: TasksServer;
let projectId: string;
beforeEach(async () => {
  dir = await tempDir("pi-canopy-task-race-");
  booted = await bootTasksServer({ dir, provider: createScriptedProvider() });
  projectId = (await addProject(booted, dir)).id;
});
afterEach(async () => {
  await booted.server.close();
  await removeDir(dir);
});

async function fileTask(): Promise<Task> {
  const created = await callApi(booted, "POST", `/projects/${projectId}/tasks`, {
    requestId: nextRequestId(),
    text: "the task",
  });
  return TaskResponseSchema.parse(created.json).task;
}

/**
 * Runs `write` while a commit shaped like the lifecycle one (`task.closed = "done"` through
 * `tx.doc`, as task-lifecycle.ts does) is still open: the store's cache still says open.
 */
async function duringClosingCommit<R>(taskId: string, write: () => Promise<R>): Promise<R> {
  let pending: Promise<R> | undefined;
  await booted.server.harness.commit(async (tx) => {
    const doc = await tx.doc(TaskDocs, taskId, null);
    if (doc.task === null) throw new Error("no task document");
    doc.task.closed = "done";
    pending = write();
    for (let i = 0; i < 5; i++) await new Promise<void>((resolve) => setImmediate(resolve));
  }, BACKGROUND_CONTEXT);
  if (pending === undefined) throw new Error("the write never started");
  return pending;
}

const stored = async (taskId: string) =>
  (await booted.server.harness.snapshot(TaskDocs, taskId, BACKGROUND_CONTEXT))?.task;

describe("a task write that overlaps another feature's commit", () => {
  it("an edit keeps the Done the other commit wrote", async () => {
    const task = await fileTask();
    const result = await duringClosingCommit(task.id, () =>
      booted.tasks
        .service()
        .patch({ requestId: nextRequestId(), taskId: task.id, edit: { title: "edited" } }),
    );
    expect(result).toMatchObject({ kind: "ok", task: { title: "edited", closed: "done" } });
    expect(await stored(task.id)).toMatchObject({ title: "edited", closed: "done" });
  });

  it("model fields keep the Done the other commit wrote", async () => {
    // The booted service has no namer, so it never waits for model fields: this one does.
    const service = createTaskService({
      store: booted.tasks.service().store,
      projectExists: () => true,
      thread: () => undefined,
      nameTask: () => ({ done: Promise.resolve() }),
    });
    const filed = await service.createFromText({
      requestId: nextRequestId(),
      projectId,
      text: "the task",
    });
    if (filed.kind !== "ok") throw new Error("not filed");
    const outcome = await duringClosingCommit(filed.task.id, () =>
      service.applyModelFields({
        taskId: filed.task.id,
        fields: { title: "From the model", kind: "bug", tags: ["x"] },
      }),
    );
    expect(outcome).toBe("updated");
    expect(await stored(filed.task.id)).toMatchObject({ title: "From the model", closed: "done" });
  });

  it("an undo of a filed task that cannot be deleted keeps what the other commit wrote", async () => {
    const task = await fileTask();
    const other = await fileTask();
    const service = booted.tasks.service();
    // A task another one waits on cannot be deleted, so undo drops it instead.
    await service.addBlocker({ requestId: nextRequestId(), taskId: other.id, blockerId: task.id });
    let pending: Promise<unknown> | undefined;
    await booted.server.harness.commit(async (tx) => {
      const doc = await tx.doc(TaskDocs, task.id, null);
      if (doc.task === null) throw new Error("no task document");
      doc.task.title = "renamed elsewhere";
      pending = service.undoFile({ requestId: nextRequestId(), taskId: task.id });
      for (let i = 0; i < 5; i++) await new Promise<void>((resolve) => setImmediate(resolve));
    }, BACKGROUND_CONTEXT);
    await pending;
    expect(await stored(task.id)).toMatchObject({ title: "renamed elsewhere", closed: "dropped" });
  });
});
