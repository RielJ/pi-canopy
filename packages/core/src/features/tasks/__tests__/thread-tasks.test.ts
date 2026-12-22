/** Tasks and trees together: `file_task`, trees that start on a task, and tasks that follow them. */
import { join } from "node:path";
import { FileTaskResultSchema } from "@pi-canopy/shared/canopy-tools/file-task";
import { ApiErrorSchema } from "@pi-canopy/shared/errors";
import { ListTasksResponseSchema, TaskResponseSchema } from "@pi-canopy/shared/tasks/task-requests";
import type { TaskRow } from "@pi-canopy/shared/tasks/task";
import { CreateTreeResponseSchema } from "@pi-canopy/shared/tree/tree-routes";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadRecord } from "@/features/trees/records/thread-records";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "@/lib/git/testing/temp-repo";
import { createFileTaskTool } from "../file-task-tool";
import { bootTasks, nextRequestId, startThread, type TasksTestServer } from "../testing";

let dir: string;
let repo: TempRepo;
let app: TasksTestServer;

beforeEach(async () => {
  dir = await tempDir("pi-canopy-thread-tasks-");
  repo = await createTempRepo(join(dir, "work", "repo"));
  await repo.write("README.md", "one\n");
  repo.commit("first");
  app = await bootTasks({ dir, repoPath: repo.path });
});

afterEach(async () => {
  await app.server.close();
  await removeDir(dir);
});

async function createTask(text: string): Promise<TaskRow> {
  const res = await app.call("POST", `/projects/${app.projectId}/tasks`, {
    requestId: nextRequestId(),
    text,
  });
  return TaskResponseSchema.parse(res.json).task;
}

const taskNow = async (id: string): Promise<TaskRow> =>
  TaskResponseSchema.parse((await app.call("GET", `/tasks/${id}`)).json).task;

const listTasks = async (): Promise<TaskRow[]> =>
  ListTasksResponseSchema.parse((await app.call("GET", `/projects/${app.projectId}/tasks`)).json)
    .tasks;

const startOn = (taskId: string, body: Readonly<Record<string, unknown>> = {}) =>
  app.call("POST", "/roots", {
    requestId: nextRequestId(),
    repoPath: app.repoPath,
    projectId: app.projectId,
    task: { from: "existing", taskId },
    ...body,
  });

const records = () => app.trees.parts().records;

function threadOf(id: string): ThreadRecord {
  const thread = records().getThread(id);
  if (thread === undefined) throw new Error(`no thread ${id}`);
  return thread;
}

describe("a tree on a task", () => {
  it("takes the task, and starts with its title and text", async () => {
    const task = await createTask("Graph cards overlap\nAfter a resize.");
    const res = await startOn(task.id, { message: "Start with the layout." });
    expect(res.status).toBe(200);
    const { tree } = CreateTreeResponseSchema.parse(res.json);
    expect(await taskNow(task.id)).toMatchObject({ takenBy: tree.id, state: "taken" });
    const head = threadOf(tree.id);
    expect(head.title).toBe("Graph cards overlap");
    const session =
      head.sessionId === null ? undefined : app.fake.store.sessions.get(head.sessionId);
    const entries = session?.entries ?? [];
    const text = entries.flatMap((entry) =>
      entry.kind === "user"
        ? entry.parts.map((part) => (part.type === "text" ? part.markdown : ""))
        : [],
    );
    expect(text).toEqual([
      "Task graph-cards-overlap (question): Graph cards overlap\n\n" +
        "Graph cards overlap\nAfter a resize.\n\nStart with the layout.",
    ]);
  });

  it("is refused for a taken or unknown task, before a session starts", async () => {
    const task = await createTask("Graph cards overlap");
    expect((await startOn(task.id)).status).toBe(200);
    const sessions = app.fake.store.sessions.size;
    const again = await startOn(task.id);
    expect(again.status).toBe(409);
    expect(ApiErrorSchema.parse(again.json).error.code).toBe("task_taken");
    expect((await startOn("nope")).status).toBe(404);
    expect(app.fake.store.sessions.size).toBe(sessions);
    expect(records().listTrees()).toHaveLength(1);
  });

  it("moves the task when the tree closes and reopens", async () => {
    const task = await createTask("Graph cards overlap");
    const { tree } = CreateTreeResponseSchema.parse((await startOn(task.id)).json);
    const post = async (path: string, body: Readonly<Record<string, unknown>> = {}) => {
      const res = await app.call("POST", path, { requestId: nextRequestId(), ...body });
      expect(res.status).toBe(200);
    };
    await post(`/threads/${tree.id}/close-tree`, { outcome: "done", force: true });
    expect(await taskNow(task.id)).toMatchObject({ closed: "done", takenBy: tree.id });
    await post(`/threads/${tree.id}/reopen-tree`);
    expect(await taskNow(task.id)).toMatchObject({ closed: null, takenBy: tree.id });
    await post(`/threads/${tree.id}/close-tree`, { outcome: "abandoned", force: true });
    expect(await taskNow(task.id)).toMatchObject({ closed: null, takenBy: null });
  });
});

describe("a taken task", () => {
  async function childWithTask(): Promise<{ taskId: string; threadId: string }> {
    const headId = await startThread({ app });
    const child = records().createThread({
      id: "child",
      treeId: headId,
      parentId: headId,
      kind: "fork",
      title: "Child",
      mode: "discuss",
    });
    const task = await createTask("Graph cards overlap");
    expect(app.tasks.service().takeTask({ taskId: task.id, threadId: child.id }).kind).toBe("ok");
    return { taskId: task.id, threadId: child.id };
  }

  it("follows its node to Done, back, and to dropped", async () => {
    const { taskId, threadId } = await childWithTask();
    records().updateThread({ id: threadId, patch: { lifecycle: "completed" } });
    expect((await taskNow(taskId)).closed).toBe("done");
    records().updateThread({ id: threadId, patch: { lifecycle: "active" } });
    expect((await taskNow(taskId)).closed).toBeNull();
    records().updateThread({ id: threadId, patch: { lifecycle: "dropped" } });
    expect((await taskNow(taskId)).takenBy).toBeNull();
  });

  it("stays as it is when the node's change rolls back", async () => {
    const { taskId, threadId } = await childWithTask();
    expect(() =>
      records().batch(() => {
        records().updateThread({ id: threadId, patch: { lifecycle: "completed" } });
        throw new Error("no");
      }),
    ).toThrow("no");
    expect(threadOf(threadId).lifecycle).toBe("active");
    expect((await taskNow(taskId)).closed).toBeNull();
  });
});

describe("file_task", () => {
  const args = { title: "Cards overlap", body: "After a resize.", kind: "bug" };

  function run(
    threadId: string,
    callId: string,
    input: Readonly<Record<string, string | boolean>>,
  ) {
    const tool = createFileTaskTool({ records: records(), tasks: () => app.tasks.service() });
    const call = tool.prepare(input);
    if (call.kind === "invalid") throw new Error(call.message);
    return call.run({ threadId, key: `${threadId}:${callId}` }).result;
  }

  it("files a task from a node's session", async () => {
    const headId = await startThread({ app });
    app.fake.script([
      {
        steps: [
          {
            kind: "toolCall",
            name: "file_task",
            toolKind: "other",
            paths: [],
            args,
            output: "",
          },
        ],
        usage: null,
      },
    ]);
    const sent = await app.call("POST", `/threads/${headId}/messages`, {
      requestId: nextRequestId(),
      text: "File it",
    });
    expect(sent.status).toBe(200);
    await vi.waitFor(async () => {
      expect(await listTasks()).toMatchObject([
        { title: "Cards overlap", kind: "bug", filedBy: { kind: "thread", threadId: headId } },
      ]);
    });
  });

  it("files once per call, and names the matches of a duplicate", async () => {
    const headId = await startThread({ app });
    const first = run(headId, "call-1", args);
    expect(FileTaskResultSchema.parse(JSON.parse(first.text)).outcome).toBe("filed");
    expect(run(headId, "call-1", args)).toEqual(first);
    const second = run(headId, "call-2", args);
    expect(FileTaskResultSchema.parse(JSON.parse(second.text))).toMatchObject({
      outcome: "duplicate",
      matches: [{ slug: "cards-overlap" }],
    });
    expect(await listTasks()).toHaveLength(1);
  });

  it("takes the task, and says why it cannot take a second one", async () => {
    const headId = await startThread({ app });
    run(headId, "call-1", { ...args, take: true });
    expect((await listTasks())[0]?.takenBy).toBe(headId);
    const second = run(headId, "call-2", { ...args, title: "Unrelated crash", take: true });
    expect(second.kind).toBe("error");
    expect(second.text).toMatch(/^has_task: /);
  });
});
