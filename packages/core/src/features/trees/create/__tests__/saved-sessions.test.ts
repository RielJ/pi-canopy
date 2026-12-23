/** History over the routes: listing the harness's own sessions and resuming one as a tree. */
import { join } from "node:path";
import { SavedSessionsResponseSchema } from "@pi-canopy/shared/tree/saved-sessions";
import { CreateTreeResponseSchema } from "@pi-canopy/shared/tree/tree-routes";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bootTasks, nextRequestId, type TasksTestServer } from "@/features/tasks/testing";
import { createTempRepo, removeDir, tempDir } from "@/lib/git/testing/temp-repo";

let dir: string;
let app: TasksTestServer;

beforeEach(async () => {
  dir = await tempDir("pi-canopy-saved-");
  const repo = await createTempRepo(join(dir, "work", "repo"));
  await repo.write("README.md", "one\n");
  repo.commit("first");
  app = await bootTasks({ dir, repoPath: repo.path });
});
afterEach(async () => {
  await app.server.close();
  await removeDir(dir);
});

const records = () => app.trees.parts().records;
const save = () => app.fake.saveOutside({ cwd: app.repoPath, message: "Fix the login\nplease" });
const post = (savedId: string, requestId = nextRequestId()) =>
  app.call("POST", `/projects/${app.projectId}/saved-sessions/resume`, { requestId, savedId });

async function resume(savedId: string, requestId?: string) {
  const res = await post(savedId, requestId);
  expect(res.status).toBe(200);
  return CreateTreeResponseSchema.parse(res.json).tree;
}
async function list() {
  const res = await app.call("GET", `/projects/${app.projectId}/saved-sessions`);
  expect(res.status).toBe(200);
  return SavedSessionsResponseSchema.parse(res.json).sessions;
}

describe("saved sessions", () => {
  it("become a tree in the project folder, with their title, count and model", async () => {
    const savedId = save();
    expect(await list()).toMatchObject([{ savedId, firstMessage: "Fix the login\nplease" }]);
    const { id } = await resume(savedId);
    expect(records().getThread(id)).toMatchObject({
      title: "Fix the login",
      mode: "discuss",
      worktreePath: null,
      messageCount: 2,
      runSettings: { model: { provider: "fake", id: "fake-large" } },
    });
    expect(records().getTree(id)).toMatchObject({ projectId: app.projectId, harness: "pi" });
    expect(await list()).toMatchObject([{ savedId, threadId: id }]);
  });

  it("go on where they stopped", async () => {
    const { id } = await resume(save());
    const res = await app.call("POST", `/threads/${id}/messages`, {
      requestId: nextRequestId(),
      text: "And the logout",
    });
    expect(res.status).toBe(200);
    const sessionId = records().getThread(id)?.sessionId ?? null;
    if (sessionId === null) throw new Error("the head has no session");
    await vi.waitFor(() => {
      const kinds = app.fake.store.sessions.get(sessionId)?.entries.map((entry) => entry.kind);
      expect(kinds).toEqual(["user", "assistant", "user", "assistant"]);
    });
  });

  it("make one tree each, also for two resumes at once and a repeated request", async () => {
    const savedId = save();
    const requestId = nextRequestId();
    const trees = await Promise.all([resume(savedId, requestId), resume(savedId)]);
    trees.push(await resume(savedId, requestId));
    expect(new Set(trees.map((tree) => tree.id)).size).toBe(1);
    expect(records().listTrees()).toHaveLength(1);
  });

  it("bring an archived one back", async () => {
    const savedId = save();
    const { id } = await resume(savedId);
    records().updateThread({ id, patch: { archived: true } });
    expect((await resume(savedId)).id).toBe(id);
    expect(records().getThread(id)?.archived).toBe(false);
  });

  it("answer 404 for one that is not there", async () => {
    expect((await post("../../etc/passwd")).status).toBe(404);
    expect(records().listTrees()).toEqual([]);
  });
});
