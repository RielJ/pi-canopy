/** Tasks and trees together: `file_task`, trees that start on a task, and tasks that follow them. */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { FileTaskResultSchema } from "@pi-canopy/shared/canopy-tools/file-task";
import { ApiErrorSchema } from "@pi-canopy/shared/errors";
import { ListTasksResponseSchema, TaskResponseSchema } from "@pi-canopy/shared/tasks/task-requests";
import type { TaskRow } from "@pi-canopy/shared/tasks/task";
import { CreateTreeResponseSchema } from "@pi-canopy/shared/tree/tree-routes";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadRecord } from "@/features/trees/records/thread-records";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "@/lib/git/testing/temp-repo";
import { createChildTasks } from "../child-tasks";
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

const addNode = (headId: string, id: string) =>
  records().createThread({
    id,
    treeId: headId,
    parentId: headId,
    kind: "fork",
    title: id,
    mode: "build",
  });

const link = (taskId: string, threadId: string) =>
  app.call("POST", `/tasks/${taskId}/link`, { requestId: nextRequestId(), threadId });

describe("work that lands on the session's branch", () => {
  async function worktreeOf(threadId: string): Promise<string> {
    const { worktrees } = app.trees.parts().lifecycle;
    const made = await worktrees.ensure({ threadId, kind: "build" });
    if (made.kind !== "ready") throw new Error("no worktree");
    return made.path;
  }

  const mergeSession = async (headId: string) => {
    const res = await app.call("POST", `/roots/${headId}/merge-feature`, {
      requestId: nextRequestId(),
    });
    expect(res.status).toBe(200);
  };

  it("finishes the tasks of the session and its finished nodes at the merge", async () => {
    const headId = await startThread({ app });
    const path = await worktreeOf(headId);
    const tasks = {
      head: await createTask("Session work"),
      done: await createTask("Parser rewrite"),
      active: await createTask("Lexer speed"),
    };
    for (const id of ["done", "active"] as const) {
      addNode(headId, id);
      await worktreeOf(id);
      expect((await link(tasks[id].id, id)).status).toBe(200);
    }
    expect((await link(tasks.head.id, headId)).status).toBe(200);

    records().updateThread({ id: "done", patch: { lifecycle: "completed" } });
    expect((await taskNow(tasks.done.id)).closed).toBeNull();

    await writeFile(join(path, "a.ts"), "a\n");
    repo.git("-C", path, "add", "-A");
    repo.git("-C", path, "commit", "--quiet", "--no-gpg-sign", "-m", "a");
    await mergeSession(headId);
    expect((await taskNow(tasks.head.id)).closed).toBe("done");
    expect(await taskNow(tasks.done.id)).toMatchObject({ closed: "done", takenBy: "done" });
    expect((await taskNow(tasks.active.id)).closed).toBeNull();
  });

  it("notes the merge once on each task an agent closed before it", async () => {
    const headId = await startThread({ app });
    const path = await worktreeOf(headId);
    addNode(headId, "node");
    const close = (slug: string) =>
      app.tasks.service().finishBySlug({
        requestId: nextRequestId(),
        projectId: app.projectId,
        slug,
        note: "In abc1234 on the session's branch.",
      });
    const first = await createTask("Parser rewrite");
    const second = await createTask("Lexer speed");
    const elsewhere = await createTask("Not this session's");
    for (const { id, slug } of [first, second]) {
      expect((await link(id, "node")).status).toBe(200);
      close(slug);
    }
    close(elsewhere.slug);
    records().updateThread({ id: "node", patch: { lifecycle: "completed" } });

    await writeFile(join(path, "a.ts"), "a\n");
    repo.git("-C", path, "add", "-A");
    repo.git("-C", path, "commit", "--quiet", "--no-gpg-sign", "-m", "a");
    await mergeSession(headId);
    await mergeSession(headId);
    const closed = "\n\n**Closed by an agent:** In abc1234 on the session's branch.";
    const merged = "\n\n**Merged:** this work is in the base branch now.";
    expect((await taskNow(first.id)).body).toBe(`Parser rewrite${closed}${merged}`);
    expect((await taskNow(second.id)).body).toBe(`Lexer speed${closed}${merged}`);
    expect((await taskNow(elsewhere.id)).body).toBe(`Not this session's${closed}`);
  });
});

describe("linking a thread to a task", () => {
  it("links, refuses a second taker, and unlinks", async () => {
    const headId = await startThread({ app });
    addNode(headId, "node");
    const task = await createTask("Parser rewrite");
    expect((await link(task.id, "node")).status).toBe(200);
    expect(await taskNow(task.id)).toMatchObject({ takenBy: "node", state: "taken" });
    expect((await link(task.id, headId)).status).toBe(409);
    expect((await link(task.id, "nope")).status).toBe(404);
    const res = await app.call("POST", `/tasks/${task.id}/unlink`, { requestId: nextRequestId() });
    expect(res.status).toBe(200);
    expect(await taskNow(task.id)).toMatchObject({ takenBy: null, threads: ["node"] });
  });

  it("lets a thread go on to a next task once its last one is done", async () => {
    const headId = await startThread({ app });
    const first = await createTask("Parser rewrite");
    const second = await createTask("Lexer speed");
    expect((await link(first.id, headId)).status).toBe(200);
    expect((await link(second.id, headId)).status).toBe(409);
    app.tasks.service().close({ requestId: nextRequestId(), taskId: first.id, closed: "done" });
    expect((await link(second.id, headId)).status).toBe(200);
    records().updateThread({ id: headId, patch: { lifecycle: "dropped" } });
    expect(await taskNow(first.id)).toMatchObject({ closed: "done", takenBy: headId });
    expect((await taskNow(second.id)).takenBy).toBeNull();
  });
});

describe("tasks a lead names for its children", () => {
  it("checks the slugs, and hands on the lead's own task", async () => {
    const headId = await startThread({ app });
    addNode(headId, "node");
    const own = await createTask("Parser rewrite");
    const held = await createTask("Lexer speed");
    addNode(headId, "other");
    expect((await link(own.id, headId)).status).toBe(200);
    expect((await link(held.id, "other")).status).toBe(200);
    const tasks = createChildTasks({ records: records(), tasks: () => app.tasks.service() });
    const refusal = (...slugs: string[]) =>
      tasks.refusal(
        headId,
        slugs.map((task) => ({ title: "Part", task })),
      );
    expect(refusal("nope")).toBe('"Part": there is no task with slug nope.');
    expect(refusal(held.slug)).toMatch(/^"Part": /);
    expect(refusal(own.slug, own.slug)).toBe(`Only one of them can take the task ${own.slug}.`);
    expect(refusal(own.slug)).toBeUndefined();
    expect(tasks.take("node", own.slug)).toBeUndefined();
    expect((await taskNow(own.id)).takenBy).toBe("node");
    expect(tasks.take("node", held.slug)).toMatch(/taken by/);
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
