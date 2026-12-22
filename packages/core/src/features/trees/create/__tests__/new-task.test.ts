/** A tree that starts on a new task: its head is told to find or file the task itself. */
import { join } from "node:path";
import { ListTasksResponseSchema, TaskResponseSchema } from "@pi-canopy/shared/tasks/task-requests";
import type { TaskRow } from "@pi-canopy/shared/tasks/task";
import { CreateTreeResponseSchema } from "@pi-canopy/shared/tree/tree-routes";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FakeSessionRecord } from "@/features/harness/fake/fake-store";
import {
  bootTasks,
  nextRequestId,
  startThread,
  type TasksTestServer,
} from "@/features/tasks/testing";
import { createTempRepo, removeDir, tempDir } from "@/lib/git/testing/temp-repo";
import { taskStartInstructions } from "../task-start-instructions";

let dir: string;
let app: TasksTestServer;

beforeEach(async () => {
  dir = await tempDir("pi-canopy-new-task-");
  const repo = await createTempRepo(join(dir, "work", "repo"));
  await repo.write("README.md", "one\n");
  repo.commit("first");
  app = await bootTasks({ dir, repoPath: repo.path });
});

afterEach(async () => {
  await app.server.close();
  await removeDir(dir);
});

const MESSAGE = "Login button flickers\nSeen in Safari.";
/** The first line of the instruction, whatever the kind. */
const MARK = "This thread starts on a task.";

const start = (kind: string, requestId = nextRequestId()) =>
  app.call("POST", "/roots", {
    requestId,
    repoPath: app.repoPath,
    projectId: app.projectId,
    message: MESSAGE,
    task: { from: "new", kind },
  });

async function startHead(kind: string): Promise<string> {
  const res = await start(kind);
  expect(res.status).toBe(200);
  return CreateTreeResponseSchema.parse(res.json).tree.id;
}

const listTasks = async (): Promise<TaskRow[]> =>
  ListTasksResponseSchema.parse((await app.call("GET", `/projects/${app.projectId}/tasks`)).json)
    .tasks;

const records = () => app.trees.parts().records;

function sessionOf(threadId: string): FakeSessionRecord {
  const sessionId = records().getThread(threadId)?.sessionId ?? null;
  const session = sessionId === null ? undefined : app.fake.store.sessions.get(sessionId);
  if (session === undefined) throw new Error(`no session for ${threadId}`);
  return session;
}

const userParts = (session: FakeSessionRecord) =>
  session.entries.flatMap((entry) => (entry.kind === "user" ? entry.parts : []));

async function send(threadId: string, text: string): Promise<void> {
  const res = await app.call("POST", `/threads/${threadId}/messages`, {
    requestId: nextRequestId(),
    text,
  });
  expect(res.status).toBe(200);
}

const replied = (threadId: string) =>
  vi.waitFor(() => {
    expect(sessionOf(threadId).entries.some((entry) => entry.kind === "assistant")).toBe(true);
  });

describe("a tree from a new task", () => {
  it.each(["bug", "auto"] as const)(
    "tells the head to find or file it (%s), files nothing, and shows only the user's text",
    async (kind) => {
      const headId = await startHead(kind);
      const session = sessionOf(headId);
      expect(session.systemPrompt).toContain(taskStartInstructions(kind));
      expect(userParts(session)).toEqual([{ type: "text", markdown: MESSAGE }]);
      expect(await listTasks()).toEqual([]);
    },
  );

  it("names the tools, the picked kind, and when the instruction ends", () => {
    expect(taskStartInstructions("bug")).toContain('`take: true` and `kind: "bug"`');
    const auto = taskStartInstructions("auto");
    expect(auto).toContain("the kind that fits (bug, feature or question)");
    for (const name of ["search_tasks", "take_task", "file_task"]) expect(auto).toContain(name);
    expect(auto).toContain("Once this thread has taken a task, this no longer applies.");
  });

  it("does not tell a head without a new task", async () => {
    const plain = await startThread({ app });
    expect(sessionOf(plain).systemPrompt).not.toContain(MARK);

    const made = await app.call("POST", `/projects/${app.projectId}/tasks`, {
      requestId: nextRequestId(),
      text: "Graph cards overlap",
    });
    const { task } = TaskResponseSchema.parse(made.json);
    const res = await app.call("POST", "/roots", {
      requestId: nextRequestId(),
      repoPath: app.repoPath,
      projectId: app.projectId,
      task: { from: "existing", taskId: task.id },
    });
    const { tree } = CreateTreeResponseSchema.parse(res.json);
    expect(sessionOf(tree.id).systemPrompt).not.toContain(MARK);
  });

  it("does not tell a child or a fork of the head", async () => {
    const headId = await startHead("bug");
    await replied(headId);

    const forked = await app.call("POST", `/threads/${headId}/fork`, {
      requestId: nextRequestId(),
      title: "Fork",
    });
    expect(forked.status).toBe(200);
    const fork = records()
      .listThreads({ treeId: headId })
      .find((thread) => thread.title === "Fork");
    if (fork === undefined) throw new Error("no fork");
    expect(sessionOf(fork.id).systemPrompt).not.toContain(MARK);

    records().createThread({
      id: "child",
      treeId: headId,
      parentId: headId,
      kind: "fork",
      title: "Child",
      mode: "discuss",
    });
    await send("child", "Look into it");
    await vi.waitFor(() => expect(sessionOf("child").systemPrompt).not.toContain(MARK));
  });

  it("still tells the head after it moves into its own worktree (F148)", async () => {
    const headId = await startHead("bug");
    await replied(headId);
    const before = records().getThread(headId);
    expect(before?.mode).toBe("discuss");
    const res = await app.call("POST", `/threads/${headId}/messages`, {
      requestId: nextRequestId(),
      text: "Build it",
      mode: "build",
    });
    expect(res.status).toBe(200);
    expect(records().getThread(headId)?.sessionId).not.toBe(before?.sessionId);
    expect(sessionOf(headId).systemPrompt).toContain(taskStartInstructions("bug"));
  });

  it("still tells the head after a server restart", async () => {
    const headId = await startHead("bug");
    await replied(headId);
    const { store } = app.fake;
    await app.server.close();
    app = await bootTasks({ dir, repoPath: app.repoPath, fake: { store } });
    await send(headId, "Go on");
    await vi.waitFor(() => expect(userParts(sessionOf(headId))).toHaveLength(2));
    expect(sessionOf(headId).systemPrompt).toContain(taskStartInstructions("bug"));
  });

  it("answers a repeated request, also a concurrent one, with the same tree", async () => {
    const requestId = nextRequestId();
    const [first, second] = await Promise.all([start("bug", requestId), start("bug", requestId)]);
    const third = await start("bug", requestId);
    expect(first.status).toBe(200);
    expect(second.json).toEqual(first.json);
    expect(third.json).toEqual(first.json);
    expect(records().listTrees()).toHaveLength(1);
    expect(app.fake.store.sessions.size).toBe(1);
  });
});
