/**
 * FR-T4 through the live routes: a branch that took a task completes, drops and reopens, and the
 * task follows each time in the same commit as the thread row.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { CommitPublication } from "@earendil-works/pi-durable";
import { CreatedThreadResponseSchema, TaskResponseSchema } from "@pi-canopy/shared/api/endpoints";
import type { TaskRow } from "@pi-canopy/shared/tasks/task";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { callApi } from "@/features/runs/testing/runs-server";
import { removeDir, tempDir } from "@/features/runs/tools/testing/temp-repo";
import { ThreadDocs } from "@/features/threads/thread-docs";
import { createRoot, threadOf } from "@/features/threads/views/testing/composed-server";
import { createScriptedProvider } from "@/lib/durable/testing/scripted-provider";
import { TaskDocs } from "./task-docs";
import {
  addProject,
  bootTasksServer,
  nextRequestId,
  type TasksServer,
} from "./testing/tasks-server";

let dir: string;
const open: TasksServer[] = [];

beforeEach(async () => {
  dir = await tempDir("pi-canopy-task-lifecycle-");
});

afterEach(async () => {
  for (const booted of open.splice(0)) await booted.server.close();
  await removeDir(dir);
});

async function createTask(booted: TasksServer, projectId: string, text: string): Promise<TaskRow> {
  const res = await callApi(booted, "POST", `/projects/${projectId}/tasks`, {
    requestId: nextRequestId(),
    text,
  });
  return TaskResponseSchema.parse(res.json).task;
}

/** Three branches of one fork group, so completing or dropping two never settles it. */
async function branches(booted: TasksServer, project: { id: string; repo: { path: string } }) {
  const rootId = await createRoot(booted, project);
  await booted.server.harness.commit(async (tx) => {
    await tx.appendEntry(threadOf(booted, rootId).conversationId, {
      kind: "canopy.test.message",
      model: [{ role: "user", content: "plan", timestamp: 1 }],
    });
  }, BACKGROUND_CONTEXT);
  const ids: string[] = [];
  for (const title of ["A", "B", "C"]) {
    const res = await callApi(booted, "POST", `/threads/${rootId}/fork`, {
      requestId: nextRequestId(),
      title,
    });
    expect(res.status).toBe(201);
    ids.push(CreatedThreadResponseSchema.parse(res.json).threadId);
  }
  return ids;
}

/** Records every commit that wrote a task document, with the thread rows it wrote. */
function watchTaskCommits(booted: TasksServer) {
  const seen: { tasks: string[]; threads: string[] }[] = [];
  const observation = booted.server.harness.observeCommits({
    advance(publication: CommitPublication) {
      const keys = (kind: string) =>
        publication.changes.flatMap((change) =>
          change.type === "document" &&
          change.record.kind === kind &&
          change.record.key !== undefined
            ? [change.record.key]
            : [],
        );
      const tasks = keys(TaskDocs.definition.kind);
      if (tasks.length > 0) seen.push({ tasks, threads: keys(ThreadDocs.definition.kind) });
    },
    end: () => undefined,
  });
  return { seen, stop: () => observation.detach() };
}

describe("a task follows its thread (FR-T4)", { timeout: 30_000 }, () => {
  it("is Done with a completed thread, free after a drop, and open again after a reopen", async () => {
    const booted = await bootTasksServer({ dir, provider: createScriptedProvider() });
    open.push(booted);
    const project = await addProject(booted, dir);
    const [a, b] = await branches(booted, project);
    if (a === undefined || b === undefined) throw new Error("no branches");
    const doneTask = await createTask(booted, project.id, "Finish the login flow");
    const dropTask = await createTask(booted, project.id, "Try the other layout");
    const service = booted.tasks.service();
    const store = booted.tasks.store();
    await service.takeTask({ taskId: doneTask.id, threadId: a });
    await service.takeTask({ taskId: dropTask.id, threadId: b });
    const row = await booted.server.harness.snapshot(ThreadDocs, a, BACKGROUND_CONTEXT);
    expect(row?.taskId).toBe(doneTask.id);

    const commits = watchTaskCommits(booted);
    const completed = await callApi(booted, "POST", `/threads/${a}/complete`, {
      requestId: nextRequestId(),
      summary: "Done.",
    });
    expect(completed.status).toBe(200);
    await vi.waitFor(() => expect(store.row(doneTask.id)?.state).toBe("done"));
    expect(store.get(doneTask.id)).toMatchObject({ closed: "done", takenBy: a, threads: [a] });

    const dropped = await callApi(booted, "POST", `/threads/${b}/drop`, {
      requestId: nextRequestId(),
    });
    expect(dropped.status).toBe(200);
    await vi.waitFor(() => expect(store.row(dropTask.id)?.state).toBe("ready"));
    expect(store.get(dropTask.id)).toMatchObject({ closed: null, takenBy: null, threads: [b] });

    const reopened = await callApi(booted, "POST", `/threads/${a}/reopen`, {
      requestId: nextRequestId(),
    });
    expect(reopened.status).toBe(200);
    await vi.waitFor(() => expect(store.row(doneTask.id)?.state).toBe("taken"));
    expect(store.get(doneTask.id)).toMatchObject({ closed: null, takenBy: a });

    // Each task write landed in the commit that changed its thread's row.
    commits.stop();
    expect(commits.seen).toEqual([
      { tasks: [doneTask.id], threads: expect.arrayContaining([a]) },
      { tasks: [dropTask.id], threads: expect.arrayContaining([b]) },
      { tasks: [doneTask.id], threads: expect.arrayContaining([a]) },
    ]);
  });

  it("stays taken when a promoted root completes; the feature merge closes it (tree-roles FR-TK1)", async () => {
    const booted = await bootTasksServer({ dir, provider: createScriptedProvider() });
    open.push(booted);
    const project = await addProject(booted, dir);
    const rootId = await createRoot(booted, project);
    await booted.server.harness.commit(async (tx) => {
      const row = await tx.doc(ThreadDocs, rootId, threadOf(booted, rootId).doc);
      row.lead = "head";
      row.featureBranch = "canopy/feat-login";
    }, BACKGROUND_CONTEXT);
    const task = await createTask(booted, project.id, "Finish the login flow");
    await booted.tasks.service().takeTask({ taskId: task.id, threadId: rootId });

    const completed = await callApi(booted, "POST", `/threads/${rootId}/complete`, {
      requestId: nextRequestId(),
      summary: "Done.",
    });
    expect(completed.status).toBe(200);
    expect(booted.tasks.store().get(task.id)).toMatchObject({ closed: null, takenBy: rootId });
  });

  it("leaves a task alone when another thread holds it or the thread has none", async () => {
    const booted = await bootTasksServer({ dir, provider: createScriptedProvider() });
    open.push(booted);
    const project = await addProject(booted, dir);
    const [a, b, c] = await branches(booted, project);
    if (a === undefined || b === undefined || c === undefined) throw new Error("no branches");
    const task = await createTask(booted, project.id, "Shared task");
    const service = booted.tasks.service();
    await service.takeTask({ taskId: task.id, threadId: a });
    // b completes with no task: nothing changes.
    await callApi(booted, "POST", `/threads/${b}/complete`, {
      requestId: nextRequestId(),
      summary: "Done.",
    });
    // a drops: the task is free; c takes it; a cannot take it back.
    await callApi(booted, "POST", `/threads/${a}/drop`, { requestId: nextRequestId() });
    const store = booted.tasks.store();
    await vi.waitFor(() => expect(store.get(task.id)?.takenBy).toBeNull());
    await expect(service.takeTask({ taskId: task.id, threadId: c })).resolves.toMatchObject({
      kind: "ok",
      task: { takenBy: c, threads: [a, c], state: "taken" },
    });
  });
});
