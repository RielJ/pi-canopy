/**
 * Tracker FR-I2, AC-I1: an Improve Start files no task. A driver takes the request's `taskId` in
 * its creating commit, and otherwise takes or files one during its discussion. Drivers are
 * standalone: no fork group on the Improve HEAD.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  CreatedThreadResponseSchema,
  ListTasksResponseSchema,
} from "@pi-canopy/shared/api/endpoints";
import type { TaskRow } from "@pi-canopy/shared/tasks/task";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { callApi } from "@/features/runs/testing/runs-server";
import { removeDir, tempDir } from "@/features/runs/tools/testing/temp-repo";
import {
  addProject,
  bootTasksServer,
  nextRequestId,
  type TasksServer,
} from "@/features/tasks/testing/tasks-server";
import { ForksDocs } from "@/features/threads/thread-docs";
import { createRoot } from "@/features/threads/views/testing/composed-server";
import {
  answer,
  createScriptedProvider,
  type ScriptedProvider,
} from "@/lib/durable/testing/scripted-provider";

const StartResponseSchema = CreatedThreadResponseSchema.extend({ rootId: z.string() });

let dir: string;
let provider: ScriptedProvider;
const open: TasksServer[] = [];

beforeEach(async () => {
  dir = await tempDir("pi-canopy-improve-task-");
  provider = createScriptedProvider();
});

afterEach(async () => {
  for (const booted of open.splice(0)) await booted.server.close();
  await removeDir(dir);
});

async function boot() {
  const booted = await bootTasksServer({ dir, provider });
  open.push(booted);
  const project = await addProject(booted, dir);
  return { booted, project };
}

async function tasksOf(booted: TasksServer, projectId: string): Promise<TaskRow[]> {
  const res = await callApi(booted, "GET", `/projects/${projectId}/tasks`);
  expect(res.status).toBe(200);
  return ListTasksResponseSchema.parse(res.json).tasks;
}

async function fileTask(booted: TasksServer, projectId: string, text: string): Promise<TaskRow> {
  await callApi(booted, "POST", `/projects/${projectId}/tasks`, {
    requestId: nextRequestId(),
    text,
  });
  const found = (await tasksOf(booted, projectId)).find((task) => task.title === text);
  if (found === undefined) throw new Error(`task ${text} was not filed`);
  return found;
}

const threadCount = (booted: TasksServer) => booted.threads.projection().threads().length;

describe("POST /projects/:id/improve takes a task (FR-I2, AC-I1)", () => {
  it("without taskId files no task and the driver takes none", async () => {
    const { booted, project } = await boot();
    provider.enqueue(answer("looking"));
    const body = {
      requestId: nextRequestId(),
      text: "Speed up the graph layout\n\nIt takes 2 s on big roots.",
    };
    const res = await callApi(booted, "POST", `/projects/${project.id}/improve`, body);
    expect(res.status).toBe(201);
    const { threadId } = StartResponseSchema.parse(res.json);

    expect(await tasksOf(booted, project.id)).toEqual([]);
    expect(booted.threads.projection().thread(threadId)?.doc.taskId).toBeUndefined();

    // A retry with the same requestId files and takes nothing.
    const again = await callApi(booted, "POST", `/projects/${project.id}/improve`, body);
    expect(again.status).toBe(200);
    expect(StartResponseSchema.parse(again.json).threadId).toBe(threadId);
    expect(await tasksOf(booted, project.id)).toEqual([]);
  });

  it("two Starts make two standalone drivers: no fork group, and the HEAD is not waiting", async () => {
    const { booted, project } = await boot();
    provider.enqueue(answer("one"), answer("two"));
    const starts = [];
    for (const text of ["First idea", "Second idea"]) {
      const res = await callApi(booted, "POST", `/projects/${project.id}/improve`, {
        requestId: nextRequestId(),
        text,
      });
      expect(res.status).toBe(201);
      starts.push(StartResponseSchema.parse(res.json));
    }
    const [first, second] = starts;
    expect(second?.rootId).toBe(first?.rootId);
    const projection = booted.threads.projection();
    for (const started of starts) {
      expect(projection.thread(started.threadId)?.doc).toMatchObject({
        forkGroupId: null,
        parentId: started.rootId,
        rootId: started.rootId,
      });
    }
    const head = projection.thread(first?.rootId ?? "");
    if (head === undefined) throw new Error("no Improve root");
    const forks = await booted.server.harness.snapshot(
      ForksDocs,
      head.conversationId,
      BACKGROUND_CONTEXT,
    );
    expect(forks?.groups ?? []).toEqual([]);
    expect(projection.status(head.id)?.kind).not.toBe("waiting");
  });

  it("with taskId the driver takes that task", async () => {
    const { booted, project } = await boot();
    const task = await fileTask(booted, project.id, "Flaky sync test");
    provider.enqueue(answer("looking"));
    const res = await callApi(booted, "POST", `/projects/${project.id}/improve`, {
      requestId: nextRequestId(),
      text: "Fix the flaky sync test",
      taskId: task.id,
    });
    expect(res.status).toBe(201);
    const { threadId } = StartResponseSchema.parse(res.json);
    expect(await tasksOf(booted, project.id)).toEqual([
      expect.objectContaining({ id: task.id, takenBy: threadId, threads: [threadId] }),
    ]);
    expect(booted.threads.projection().thread(threadId)?.doc.taskId).toBe(task.id);
  });

  it("refuses a taken or closed taskId and creates no driver", async () => {
    const { booted, project } = await boot();
    const holder = await createRoot(booted, project);
    const taken = await fileTask(booted, project.id, "Held task");
    await booted.tasks.service().takeTask({ taskId: taken.id, threadId: holder });
    const closed = await fileTask(booted, project.id, "Dropped task");
    await callApi(booted, "POST", `/tasks/${closed.id}/close`, {
      requestId: nextRequestId(),
      closed: "dropped",
    });
    const start = (taskId: string) =>
      callApi(booted, "POST", `/projects/${project.id}/improve`, {
        requestId: nextRequestId(),
        text: "Take it",
        taskId,
      });

    const first = await start(taken.id);
    // The first Start makes the Improve root (and its anchor) before the take is checked.
    const before = threadCount(booted);
    expect(first.status).toBe(409);
    expect(first.json).toMatchObject({ error: { code: "task_taken" } });
    expect(JSON.stringify(first.json)).toContain(holder);
    const second = await start(closed.id);
    expect(second.status).toBe(409);
    expect(second.json).toMatchObject({ error: { code: "conflict" } });
    expect((await start("no-such-task")).status).toBe(404);

    expect(threadCount(booted)).toBe(before);
    expect(
      booted.threads
        .projection()
        .threads()
        .filter((thread) => thread.doc.kind === "side_quest"),
    ).toEqual([]);
    expect(provider.requests).toHaveLength(0);
  });
});
