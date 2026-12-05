/**
 * The agent's task tools (tracker spec FR-A1–A4, AC-T4) through a scripted model on the live
 * server's composition: search, file with the duplicate gate, link, and update of the taken task.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { ListTasksResponseSchema, TaskResponseSchema } from "@pi-canopy/shared/api/endpoints";
import {
  FILE_TASK_TOOL_NAME,
  FileTaskResultSchema,
  LINK_BLOCKER_TOOL_NAME,
  LinkBlockerResultSchema,
  SEARCH_TASKS_TOOL_NAME,
  SearchTasksResultSchema,
  UPDATE_TASK_TOOL_NAME,
  UpdateTaskResultSchema,
} from "@pi-canopy/shared/tasks/task-tools";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { callApi } from "@/features/runs/testing/runs-server";
import { removeDir, tempDir } from "@/features/runs/tools/testing/temp-repo";
import { createRoot } from "@/features/threads/views/testing/composed-server";
import {
  answer,
  callTools,
  createScriptedProvider,
  type ScriptedProvider,
  toolCall,
} from "@/lib/durable/testing/scripted-provider";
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
  dir = await tempDir("pi-canopy-task-tools-");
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
  const rootId = await createRoot(booted, project);
  return { booted, projectId: project.id, rootId };
}

/** Sends `text` to `threadId` and waits until the run ends and the script is used up. */
async function send(booted: TasksServer, threadId: string, text: string): Promise<void> {
  const res = await callApi(booted, "POST", `/threads/${threadId}/messages`, {
    requestId: nextRequestId(),
    text,
  });
  expect(res.status).toBeLessThan(300);
  const thread = booted.threads.projection().thread(threadId);
  const conversation = await booted.server.harness.conversation(thread!.conversationId, ctx);
  await vi.waitFor(async () => {
    await conversation?.waitForIdle(ctx);
    expect(provider.pending()).toBe(0);
  });
  await conversation?.waitForIdle(ctx);
}

/** Tool results named `toolName` on the thread, oldest first. */
async function toolResults(booted: TasksServer, threadId: string, toolName: string) {
  const thread = booted.threads.projection().thread(threadId);
  const conversation = await booted.server.harness.conversation(thread!.conversationId, ctx);
  const list = (await conversation!.entries({ order: "ascending" }, 200, undefined, ctx)).items;
  const out: { details: unknown; isError: boolean; text: string }[] = [];
  for (const entry of list) {
    const message = entry.model?.[0];
    if (message?.role === "toolResult" && message.toolName === toolName) {
      const text = message.content.map((part) => (part.type === "text" ? part.text : "")).join("");
      out.push({ details: message.details, isError: message.isError, text });
    }
  }
  return out;
}

async function listTasks(booted: TasksServer, projectId: string) {
  const res = await callApi(booted, "GET", `/projects/${projectId}/tasks`);
  expect(res.status).toBe(200);
  return ListTasksResponseSchema.parse(res.json).tasks;
}

describe("task tools", () => {
  it("file_task files, refuses a duplicate, then files it as distinct with a footer", async () => {
    const { booted, projectId, rootId } = await boot();
    const args = {
      title: "Graph cards overlap after a window resize",
      body: "Resize the window and the cards overlap.",
      kind: "bug",
    };
    provider.enqueue(
      callTools(toolCall(FILE_TASK_TOOL_NAME, args)),
      callTools(toolCall(FILE_TASK_TOOL_NAME, { ...args, tags: ["Graph"] })),
      callTools(
        toolCall(FILE_TASK_TOOL_NAME, { ...args, distinct: true, reason: "Only on Safari." }),
      ),
      answer("filed"),
    );
    await send(booted, rootId, "file it");

    const results = await toolResults(booted, rootId, FILE_TASK_TOOL_NAME);
    expect(results).toHaveLength(3);
    const [filed, duplicate, distinct] = results.map((r) => FileTaskResultSchema.parse(r.details));
    expect(filed).toMatchObject({ outcome: "filed", task: { kind: "bug", state: "ready" } });
    expect(duplicate?.outcome).toBe("duplicate");
    expect(distinct?.outcome).toBe("filed");

    const tasks = await listTasks(booted, projectId);
    expect(tasks).toHaveLength(2);
    const second = tasks.find((t) => t.body.includes("Only on Safari."));
    expect(second?.filedBy).toMatchObject({ kind: "thread", threadId: rootId });
  });

  it("two concurrent identical file_task calls create one task (AC-A2)", async () => {
    const { booted, projectId, rootId } = await boot();
    const args = { title: "Sync drops patches", body: "Seen twice.", kind: "bug" } as const;
    // Both calls in one assistant message, and both again straight on the service, unawaited.
    provider.enqueue(
      callTools(toolCall(FILE_TASK_TOOL_NAME, args), toolCall(FILE_TASK_TOOL_NAME, args)),
      answer("filed"),
    );
    await send(booted, rootId, "file twice");
    const outcomes = (await toolResults(booted, rootId, FILE_TASK_TOOL_NAME)).map(
      (r) => FileTaskResultSchema.parse(r.details).outcome,
    );
    expect(outcomes.toSorted()).toEqual(["duplicate", "filed"]);

    const service = booted.tasks.service();
    const again = { ...args, title: "Graph layout jumps on load", projectId, threadId: rootId };
    const results = await Promise.all([
      service.fileTask({ ...again, requestId: nextRequestId() }),
      service.fileTask({ ...again, requestId: nextRequestId() }),
    ]);
    expect(results.map((r) => r.kind).toSorted()).toEqual(["duplicate", "filed"]);
    expect(await listTasks(booted, projectId)).toHaveLength(2);
  });

  it("search_tasks lists only this project's open tasks, most unblocks first", async () => {
    const { booted, projectId, rootId } = await boot();
    const other = await addProject(booted, dir, "other");
    for (const [id, text] of [
      [projectId, "Leaf task\n\nbody"],
      [projectId, "Root cause task\n\nbody"],
      [other.id, "Elsewhere task\n\nbody"],
    ] as const) {
      const res = await callApi(booted, "POST", `/projects/${id}/tasks`, {
        requestId: nextRequestId(),
        text,
      });
      expect(res.status).toBe(201);
    }
    const [leaf, cause] = await listTasks(booted, projectId).then((tasks) =>
      ["Leaf task", "Root cause task"].map((title) => tasks.find((t) => t.title === title)!),
    );
    provider.enqueue(
      callTools(toolCall(LINK_BLOCKER_TOOL_NAME, { task: leaf!.slug, blockedBy: cause!.slug })),
      callTools(toolCall(SEARCH_TASKS_TOOL_NAME, {})),
      callTools(toolCall(SEARCH_TASKS_TOOL_NAME, { query: "leaf", state: "waiting" })),
      answer("searched"),
    );
    await send(booted, rootId, "look");

    const [linked] = await toolResults(booted, rootId, LINK_BLOCKER_TOOL_NAME);
    expect(LinkBlockerResultSchema.parse(linked!.details)).toMatchObject({
      task: { slug: leaf!.slug, state: "waiting" },
      blocker: { slug: cause!.slug, unblocks: 1 },
    });
    const [all, filtered] = (await toolResults(booted, rootId, SEARCH_TASKS_TOOL_NAME)).map((r) =>
      SearchTasksResultSchema.parse(r.details).tasks.map((t) => t.slug),
    );
    expect(all).toEqual([cause!.slug, leaf!.slug]);
    expect(filtered).toEqual([leaf!.slug]);
  });

  it("link_blocker refuses a cycle; update_task needs a taken task and edits it", async () => {
    const { booted, projectId, rootId } = await boot();
    const created = [];
    for (const text of ["First task\n\nbody", "Second task\n\nbody"]) {
      const res = await callApi(booted, "POST", `/projects/${projectId}/tasks`, {
        requestId: nextRequestId(),
        text,
      });
      created.push(TaskResponseSchema.parse(res.json).task);
    }
    const [a, b] = created;
    provider.enqueue(
      callTools(toolCall(LINK_BLOCKER_TOOL_NAME, { task: a!.slug, blockedBy: b!.slug })),
      callTools(toolCall(LINK_BLOCKER_TOOL_NAME, { task: b!.slug, blockedBy: a!.slug })),
      callTools(toolCall(LINK_BLOCKER_TOOL_NAME, { task: a!.slug, blockedBy: "no-such-task" })),
      callTools(toolCall(UPDATE_TASK_TOOL_NAME, { body: "new body" })),
      answer("done"),
    );
    await send(booted, rootId, "link");
    const links = await toolResults(booted, rootId, LINK_BLOCKER_TOOL_NAME);
    expect(links.map((r) => r.isError)).toEqual([false, true, true]);
    expect(links[1]?.text).toMatch(/^cycle: /);
    expect(links[2]?.text).toMatch(/^unknown_task: /);
    const [refused] = await toolResults(booted, rootId, UPDATE_TASK_TOOL_NAME);
    expect(refused).toMatchObject({ isError: true });
    expect(refused?.text).toMatch(/^no_taken_task: /);

    // Take b from a second thread (b is Ready: a waits on b), then update it from that thread.
    const threadId = await createRoot(booted, {
      id: projectId,
      repo: { path: booted.projects.service().get(projectId)!.path },
    });
    const taken = await booted.tasks.service().takeTask({ taskId: b!.id, threadId });
    expect(taken.kind).toBe("ok");
    provider.enqueue(
      callTools(toolCall(UPDATE_TASK_TOOL_NAME, { body: "Clearer body", tags: ["UI"] })),
      answer("updated"),
    );
    await send(booted, threadId, "update it");
    const [updated] = await toolResults(booted, threadId, UPDATE_TASK_TOOL_NAME);
    expect(UpdateTaskResultSchema.parse(updated!.details).task.slug).toBe(b!.slug);
    const row = TaskResponseSchema.parse((await callApi(booted, "GET", `/tasks/${b!.id}`)).json);
    expect(row.task).toMatchObject({ body: "Clearer body", tags: ["ui"] });
  });

  it("file_task stores a priority and update_task changes it alone (SP-28)", async () => {
    const { booted, projectId, rootId } = await boot();
    provider.enqueue(
      callTools(
        toolCall(FILE_TASK_TOOL_NAME, {
          title: "Checkout crashes on submit",
          body: "Every submit throws.",
          kind: "bug",
          priority: "urgent",
          take: true,
        }),
      ),
      callTools(toolCall(UPDATE_TASK_TOOL_NAME, { priority: "medium" })),
      answer("filed"),
    );
    await send(booted, rootId, "file and retriage");
    const [filed] = await toolResults(booted, rootId, FILE_TASK_TOOL_NAME);
    const result = FileTaskResultSchema.parse(filed!.details);
    expect(result.outcome).toBe("filed");
    const [updated] = await toolResults(booted, rootId, UPDATE_TASK_TOOL_NAME);
    expect(updated?.isError).toBe(false);
    const [task] = await listTasks(booted, projectId);
    expect(task).toMatchObject({ priority: "medium", body: "Every submit throws." });
  });
});
