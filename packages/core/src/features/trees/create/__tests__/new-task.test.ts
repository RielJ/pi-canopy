/** A tree that starts on a new task: the task is filed from the first message and taken. */
import { join } from "node:path";
import { ListTasksResponseSchema } from "@pi-canopy/shared/tasks/task-requests";
import type { TaskRow } from "@pi-canopy/shared/tasks/task";
import { CreateTreeResponseSchema } from "@pi-canopy/shared/tree/tree-routes";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bootTasks, nextRequestId, type TasksTestServer } from "@/features/tasks/testing";
import { createTempRepo, removeDir, tempDir } from "@/lib/git/testing/temp-repo";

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
  vi.restoreAllMocks();
  await app.server.close();
  await removeDir(dir);
});

const MESSAGE = "Login button flickers\nSeen in Safari.";

const start = (kind: string, requestId = nextRequestId()) =>
  app.call("POST", "/roots", {
    requestId,
    repoPath: app.repoPath,
    projectId: app.projectId,
    message: MESSAGE,
    task: { from: "new", kind },
  });

const listTasks = async (): Promise<TaskRow[]> =>
  ListTasksResponseSchema.parse((await app.call("GET", `/projects/${app.projectId}/tasks`)).json)
    .tasks;

const trees = () => app.trees.parts().records.listTrees();

describe("a tree from a new task", () => {
  it("files a task of the picked kind, takes it, and sends only what the user wrote", async () => {
    const res = await start("bug");
    expect(res.status).toBe(200);
    const { tree } = CreateTreeResponseSchema.parse(res.json);
    expect(await listTasks()).toMatchObject([
      { title: "Login button flickers", body: MESSAGE, kind: "bug", takenBy: tree.id },
    ]);
    const sent = [...app.fake.store.sessions.values()].flatMap(({ entries }) =>
      entries.flatMap((entry) => (entry.kind === "user" ? entry.parts : [])),
    );
    expect(sent).toEqual([{ type: "text", markdown: MESSAGE }]);
  });

  it("leaves the kind to the model with auto", async () => {
    const createFromText = vi.spyOn(app.tasks.service(), "createFromText");
    expect((await start("auto")).status).toBe(200);
    expect(createFromText).toHaveBeenCalledOnce();
    expect(createFromText.mock.calls[0]?.[0]).not.toHaveProperty("kind");
    expect(await listTasks()).toHaveLength(1);
  });

  it("answers a repeated request, also a concurrent one, with the same tree and task", async () => {
    const requestId = nextRequestId();
    const [first, second] = await Promise.all([start("bug", requestId), start("bug", requestId)]);
    const third = await start("bug", requestId);
    expect(first.status).toBe(200);
    expect(second.json).toEqual(first.json);
    expect(third.json).toEqual(first.json);
    expect(trees()).toHaveLength(1);
    expect(await listTasks()).toHaveLength(1);
    expect(app.fake.store.sessions.size).toBe(1);
  });

  it("files nothing when the tree cannot be written", async () => {
    vi.spyOn(app.trees.parts().records, "createTree").mockImplementation(() => {
      throw new Error("disk full");
    });
    expect((await start("bug")).status).toBe(500);
    expect(trees()).toEqual([]);
    expect(await listTasks()).toEqual([]);
  });
});
