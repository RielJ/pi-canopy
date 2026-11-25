/**
 * Threads take tasks (tracker FR-T3, FR-R9, FR-G1; AC-T3, AC-R2, AC-G1): `POST /roots` with
 * `task`, the `take_task` tool, `file_task` with `take: true`, and `taskId` on rows and nodes.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  CreateRootResponseSchema,
  ListThreadsResponseSchema,
  TaskResponseSchema,
} from "@pi-canopy/shared/api/endpoints";
import type { TaskRow } from "@pi-canopy/shared/tasks/task";
import {
  FILE_TASK_TOOL_NAME,
  FileTaskResultSchema,
  TAKE_TASK_TOOL_NAME,
  TakeTaskResultSchema,
} from "@pi-canopy/shared/tasks/task-tools";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { callApi } from "@/features/runs/testing/runs-server";
import { buildGraph } from "@/features/sync/graph";
import { removeDir, tempDir } from "@/features/runs/tools/testing/temp-repo";
import { createRoot } from "@/features/threads/views/testing/composed-server";
import {
  answer,
  callTools,
  createScriptedProvider,
  type ScriptedProvider,
  toolCall,
} from "@/lib/durable/testing/scripted-provider";
import { renderTaskStart, TASK_START_SECTION_KEY } from "./task-start-section";
import {
  addProject,
  bootTasksServer,
  nextRequestId,
  type TasksServer,
} from "./testing/tasks-server";

const ctx = BACKGROUND_CONTEXT;
let dir: string;
let provider: ScriptedProvider;
const open: TasksServer[] = [];

beforeEach(async () => {
  dir = await tempDir("pi-canopy-task-take-");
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

async function fileTask(booted: TasksServer, projectId: string, text: string): Promise<TaskRow> {
  const res = await callApi(booted, "POST", `/projects/${projectId}/tasks`, {
    requestId: nextRequestId(),
    text,
  });
  expect(res.status).toBe(201);
  return TaskResponseSchema.parse(res.json).task;
}

async function getTask(booted: TasksServer, taskId: string): Promise<TaskRow> {
  return TaskResponseSchema.parse((await callApi(booted, "GET", `/tasks/${taskId}`)).json).task;
}

/** Waits until `threadId`'s run ends and the script is used up. */
async function settle(booted: TasksServer, threadId: string): Promise<void> {
  const thread = booted.threads.projection().thread(threadId);
  const conversation = await booted.server.harness.conversation(thread!.conversationId, ctx);
  await vi.waitFor(async () => {
    await conversation?.waitForIdle(ctx);
    expect(provider.pending()).toBe(0);
  });
  await conversation?.waitForIdle(ctx);
}

async function send(booted: TasksServer, threadId: string, text: string): Promise<void> {
  const res = await callApi(booted, "POST", `/threads/${threadId}/messages`, {
    requestId: nextRequestId(),
    text,
  });
  expect(res.status).toBeLessThan(300);
  await settle(booted, threadId);
}

/** The thread's entries' model messages with `role`, oldest first. */
async function messages(booted: TasksServer, threadId: string) {
  const thread = booted.threads.projection().thread(threadId);
  const conversation = await booted.server.harness.conversation(thread!.conversationId, ctx);
  const list = (await conversation!.entries({ order: "ascending" }, 200, undefined, ctx)).items;
  return list.flatMap((entry) => entry.model ?? []);
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part: { type?: string; text?: string }) => (part.type === "text" ? part.text : ""))
    .join("");
}

async function toolResults(booted: TasksServer, threadId: string, toolName: string) {
  return (await messages(booted, threadId)).flatMap((message) =>
    message.role === "toolResult" && message.toolName === toolName
      ? [{ details: message.details, isError: message.isError, text: textOf(message.content) }]
      : [],
  );
}

async function threadRows(booted: TasksServer) {
  const res = await callApi(booted, "GET", "/threads");
  expect(res.status).toBe(200);
  return ListThreadsResponseSchema.parse(res.json).threads;
}

async function rootCount(booted: TasksServer): Promise<number> {
  return (await threadRows(booted)).length;
}

describe("POST /roots with an existing task (FR-R9, AC-R2)", () => {
  it("takes the task, puts its context ahead of the text, and shows taskId", async () => {
    const { booted, project } = await boot();
    const task = await fileTask(
      booted,
      project.id,
      "Graph cards overlap\n\nResize and they overlap.",
    );
    provider.enqueue(answer("on it"));
    const body = {
      requestId: nextRequestId(),
      repoPath: project.repo.path,
      projectId: project.id,
      message: "Start with the layout code.",
      task: { from: "existing", taskId: task.id },
    };
    const res = await callApi(booted, "POST", "/roots", body);
    expect(res.status).toBe(201);
    const root = CreateRootResponseSchema.parse(res.json).root;
    expect(root.title).toBe(task.title);
    await settle(booted, root.id);

    const [first] = (await messages(booted, root.id)).filter((m) => m.role === "user");
    expect(textOf(first?.content)).toBe(
      `Task ${task.slug} (question): Graph cards overlap\n\nGraph cards overlap\n\nResize and they overlap.\n\nStart with the layout code.`,
    );
    expect(await getTask(booted, task.id)).toMatchObject({ takenBy: root.id, threads: [root.id] });

    const row = (await threadRows(booted)).find((thread) => thread.id === root.id);
    expect(row?.taskId).toBe(task.id);
    const graph = buildGraph(booted.threads.projection(), { modelShortName: () => null });
    expect(graph.nodes.get(root.id)?.taskId).toBe(task.id);

    // A retry with the same requestId returns the same root and takes nothing twice.
    const again = await callApi(booted, "POST", "/roots", body);
    expect(again.status).toBe(200);
    expect(CreateRootResponseSchema.parse(again.json).root.id).toBe(root.id);
    expect(await getTask(booted, task.id)).toMatchObject({ takenBy: root.id, threads: [root.id] });
    expect(await rootCount(booted)).toBe(1);
  });

  it("with no text sends the task context alone", async () => {
    const { booted, project } = await boot();
    const task = await fileTask(booted, project.id, "Sync drops patches");
    provider.enqueue(answer("on it"));
    const res = await callApi(booted, "POST", "/roots", {
      requestId: nextRequestId(),
      repoPath: project.repo.path,
      projectId: project.id,
      task: { from: "existing", taskId: task.id },
    });
    expect(res.status).toBe(201);
    const root = CreateRootResponseSchema.parse(res.json).root;
    await settle(booted, root.id);
    const [first] = (await messages(booted, root.id)).filter((m) => m.role === "user");
    expect(textOf(first?.content)).toBe(
      `Task ${task.slug} (question): Sync drops patches\n\nSync drops patches`,
    );
  });

  it("refuses a taken, closed or unknown task and creates no root (AC-T3)", async () => {
    const { booted, project } = await boot();
    const holder = await createRoot(booted, project);
    const taken = await fileTask(booted, project.id, "Taken task");
    expect(
      (await booted.tasks.service().takeTask({ taskId: taken.id, threadId: holder })).kind,
    ).toBe("ok");
    const closed = await fileTask(booted, project.id, "Dropped task");
    const drop = await callApi(booted, "POST", `/tasks/${closed.id}/close`, {
      requestId: nextRequestId(),
      closed: "dropped",
    });
    expect(drop.status).toBe(200);
    const before = await rootCount(booted);

    const start = (taskId: string) =>
      callApi(booted, "POST", "/roots", {
        requestId: nextRequestId(),
        repoPath: project.repo.path,
        projectId: project.id,
        message: "go",
        task: { from: "existing", taskId },
      });
    const refusedTaken = await start(taken.id);
    expect(refusedTaken.status).toBe(409);
    expect(refusedTaken.json).toMatchObject({ error: { code: "task_taken" } });
    expect(JSON.stringify(refusedTaken.json)).toContain(holder);
    const refusedClosed = await start(closed.id);
    expect(refusedClosed.status).toBe(409);
    expect(refusedClosed.json).toMatchObject({ error: { code: "conflict" } });
    const unknown = await start("no-such-task");
    expect(unknown.status).toBe(404);

    expect(await rootCount(booted)).toBe(before);
    expect(await getTask(booted, taken.id)).toMatchObject({ takenBy: holder, threads: [holder] });
    expect(provider.requests).toHaveLength(0);
  });
});

describe("POST /roots with a new task (FR-G1, AC-G1)", () => {
  it("tells the first turn to find or file it, and the root takes what it files", async () => {
    const { booted, project } = await boot();
    provider.enqueue(
      callTools(
        toolCall(FILE_TASK_TOOL_NAME, {
          title: "Command palette for thread actions",
          body: "Open with Cmd-K.",
          kind: "feature",
          take: true,
        }),
      ),
      answer("filed and taken"),
    );
    const res = await callApi(booted, "POST", "/roots", {
      requestId: nextRequestId(),
      repoPath: project.repo.path,
      projectId: project.id,
      message: "Add a command palette",
      task: { from: "new", kind: "feature" },
    });
    expect(res.status).toBe(201);
    const root = CreateRootResponseSchema.parse(res.json).root;
    await settle(booted, root.id);

    // The instruction is in the prompt, not in the user message.
    const [firstRequest, secondRequest] = provider.requests;
    expect(JSON.stringify(firstRequest?.messages)).toContain(TASK_START_SECTION_KEY);
    expect(JSON.stringify(firstRequest?.messages)).toContain(
      JSON.stringify(renderTaskStart("feature")).slice(1, -1),
    );
    const [first] = (await messages(booted, root.id)).filter((m) => m.role === "user");
    expect(textOf(first?.content)).toBe("Add a command palette");

    const [filed] = await toolResults(booted, root.id, FILE_TASK_TOOL_NAME);
    const result = FileTaskResultSchema.parse(filed!.details);
    if (result.outcome !== "filed") throw new Error("expected filed");
    await vi.waitFor(async () => {
      const row = (await threadRows(booted)).find((thread) => thread.id === root.id);
      expect(row?.taskId).toBeDefined();
    });
    const row = (await threadRows(booted)).find((thread) => thread.id === root.id);
    expect(await getTask(booted, row!.taskId!)).toMatchObject({
      slug: result.task.slug,
      kind: "feature",
      takenBy: root.id,
    });
    // Once the task is taken the section renders nothing: Durable appends a removal (null) after
    // the tool result and keeps the earlier prefix, so the prompt cache still hits.
    const last = secondRequest?.messages.at(-1);
    expect(JSON.stringify(last)).toContain(`"sections":{"${TASK_START_SECTION_KEY}":null}`);
  });

  it("file_task take: true on a duplicate takes nothing", async () => {
    const { booted, project } = await boot();
    const rootId = await createRoot(booted, project);
    await fileTask(booted, project.id, "Graph cards overlap after a window resize");
    provider.enqueue(
      callTools(
        toolCall(FILE_TASK_TOOL_NAME, {
          title: "Graph cards overlap after a window resize",
          body: "Same thing.",
          kind: "bug",
          take: true,
        }),
      ),
      answer("dup"),
    );
    await send(booted, rootId, "file it");
    const [dup] = await toolResults(booted, rootId, FILE_TASK_TOOL_NAME);
    expect(FileTaskResultSchema.parse(dup!.details).outcome).toBe("duplicate");
    expect((await threadRows(booted)).find((t) => t.id === rootId)?.taskId).toBeUndefined();
  });
});

describe("take_task (FR-G1, FR-T3)", () => {
  it("takes an open task, repeats as a no-op, and returns each error code", async () => {
    const { booted, project } = await boot();
    const rootId = await createRoot(booted, project);
    const other = await createRoot(booted, project);
    const tasks: TaskRow[] = [];
    for (const text of ["Mine task", "Second task", "Theirs task", "Closed task"]) {
      tasks.push(await fileTask(booted, project.id, text));
    }
    const [a, b, c, d] = tasks;
    expect((await booted.tasks.service().takeTask({ taskId: c!.id, threadId: other })).kind).toBe(
      "ok",
    );
    await callApi(booted, "POST", `/tasks/${d!.id}/close`, {
      requestId: nextRequestId(),
      closed: "dropped",
    });
    provider.enqueue(
      callTools(toolCall(TAKE_TASK_TOOL_NAME, { task: "no-such-task" })),
      callTools(toolCall(TAKE_TASK_TOOL_NAME, { task: d!.slug })),
      callTools(toolCall(TAKE_TASK_TOOL_NAME, { task: c!.slug })),
      callTools(toolCall(TAKE_TASK_TOOL_NAME, { task: a!.slug })),
      callTools(toolCall(TAKE_TASK_TOOL_NAME, { task: a!.slug })),
      callTools(toolCall(TAKE_TASK_TOOL_NAME, { task: b!.slug })),
      answer("done"),
    );
    await send(booted, rootId, "take them");

    const results = await toolResults(booted, rootId, TAKE_TASK_TOOL_NAME);
    expect(results.map((r) => r.isError)).toEqual([true, true, true, false, false, true]);
    expect(results[0]?.text).toMatch(/^unknown_task: /);
    expect(results[1]?.text).toMatch(/^task_closed: /);
    expect(results[2]?.text).toMatch(/^task_taken: /);
    expect(results[2]?.text).toContain(other);
    expect(TakeTaskResultSchema.parse(results[3]!.details).task.slug).toBe(a!.slug);
    expect(TakeTaskResultSchema.parse(results[4]!.details).task.slug).toBe(a!.slug);
    expect(results[5]?.text).toMatch(/^has_task: /);

    expect(await getTask(booted, a!.id)).toMatchObject({ takenBy: rootId, threads: [rootId] });
    expect(await getTask(booted, b!.id)).toMatchObject({ takenBy: null });
    await vi.waitFor(async () => {
      expect((await threadRows(booted)).find((t) => t.id === rootId)?.taskId).toBe(a!.id);
    });
  });
});
