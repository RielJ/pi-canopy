import { join } from "node:path";
import { TaskResponseSchema } from "@pi-canopy/shared/tasks/task-requests";
import { CreatedThreadResponseSchema } from "@pi-canopy/shared/threads/thread-requests";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScriptedTurn } from "@/features/harness/port/contract-fixture";
import { createTempRepo, removeDir, tempDir } from "@/lib/git/testing/temp-repo";
import { bootTasks, nextRequestId, type TasksTestServer } from "@/features/tasks/testing";

let dir: string;
let app: TasksTestServer;

beforeEach(async () => {
  dir = await tempDir("pi-canopy-grow-");
  const repo = await createTempRepo(join(dir, "work", "repo"));
  await repo.write("README.md", "one\n");
  repo.commit("first");
  app = await bootTasks({ dir, repoPath: repo.path });
});
afterEach(async () => {
  await app.server.close();
  await removeDir(dir);
});

const improve = (body: Readonly<Record<string, unknown>> = {}, projectId = app.projectId) =>
  app.call("POST", `/projects/${projectId}/improve`, {
    requestId: nextRequestId(),
    text: "Plan a dark mode",
    ...body,
  });

async function startDriver(body?: Readonly<Record<string, unknown>>): Promise<string> {
  const res = await improve(body);
  expect(res).toMatchObject({ status: 200 });
  return CreatedThreadResponseSchema.parse(res.json).threadId;
}

/** The driver's turn that proposes the feature as complete. */
const proposing = (summary: string): ScriptedTurn => ({
  steps: [
    {
      kind: "toolCall",
      name: "propose_complete",
      toolKind: "other",
      paths: [],
      args: { summary },
      output: "",
    },
  ],
  usage: null,
});

const records = () => app.trees.parts().records;
const improveTrees = () =>
  records()
    .listTrees({ projectId: app.projectId })
    .filter((tree) => tree.system === "improve");

describe("POST /projects/:id/improve", () => {
  it("puts two concurrent first drivers in one Improve tree, each with its message", async () => {
    const ids = await Promise.all([startDriver(), startDriver({ text: "Plan an export" })]);
    const [tree] = improveTrees();
    expect(improveTrees()).toHaveLength(1);
    expect(new Set(ids).size).toBe(2);
    for (const id of ids) {
      expect(records().getThread(id)).toMatchObject({
        treeId: tree?.id,
        parentId: tree?.id,
        role: "driver",
        mode: "discuss",
        brief: null,
        messageCount: 1,
      });
    }
    // The head only holds them.
    expect(records().getThread(tree?.id ?? "")?.sessionId).toBeNull();
    const roots = await app.call("GET", `/roots?projectId=${app.projectId}`);
    expect(roots.json).toMatchObject({ trees: [{ id: tree?.id, system: "improve" }] });
  });

  it("makes one driver for a repeated request, also while the first is answered", async () => {
    const [first, second] = await Promise.all([
      startDriver({ requestId: "same" }),
      startDriver({ requestId: "same" }),
    ]);
    expect(second).toBe(first);
    expect(await startDriver({ requestId: "same" })).toBe(first);
    expect(records().getThread(first)?.messageCount).toBe(1);
  });

  it("keeps the driver when its message failed, and sends that on the repeat", async () => {
    const open = vi.spyOn(app.fake, "start").mockRejectedValueOnce(new Error("the host died"));
    expect((await improve({ requestId: "again" })).status).toBe(500);
    const driver = records()
      .listThreads({ treeId: improveTrees()[0]?.id ?? "" })
      .find((thread) => thread.role === "driver");
    open.mockRestore();
    expect(await startDriver({ requestId: "again" })).toBe(driver?.id);
    expect(records().getThread(driver?.id ?? "")?.messageCount).toBe(1);
  });

  it("takes the task it starts on, and refuses a second driver for it", async () => {
    const created = await app.call("POST", `/projects/${app.projectId}/tasks`, {
      requestId: nextRequestId(),
      text: "Dark mode",
    });
    const { task } = TaskResponseSchema.parse(created.json);
    const id = await startDriver({ taskId: task.id });
    const now = await app.call("GET", `/tasks/${task.id}`);
    expect(TaskResponseSchema.parse(now.json).task.takenBy).toBe(id);
    expect((await improve({ taskId: task.id })).status).toBe(409);
    expect(records().listThreads({ treeId: improveTrees()[0]?.id ?? "" })).toHaveLength(2);
  });

  it("answers 404 for a project it does not know, and makes nothing", async () => {
    expect((await improve({}, "nope")).status).toBe(404);
    expect(improveTrees()).toEqual([]);
  });

  it("never builds, and its end is not told to the head", async () => {
    const id = await startDriver();
    await vi.waitFor(() => expect(records().getThread(id)?.lastTurn?.state.kind).toBe("completed"));
    const build = await app.call("PATCH", `/threads/${id}`, {
      requestId: nextRequestId(),
      mode: "build",
    });
    expect(build.status).toBe(409);
    const done = await app.call("POST", `/threads/${id}/complete`, { requestId: nextRequestId() });
    expect(done.status).toBe(200);
    const headId = improveTrees()[0]?.id ?? "";
    expect(app.trees.parts().nodes.outbox.isPending(headId)).toBe(false);
    expect(records().getThread(headId)?.sessionId).toBeNull();
  });
});

describe("POST /threads/:id/feature-complete", () => {
  const post = (id: string, action: string, body: Readonly<Record<string, unknown>> = {}) =>
    app.call("POST", `/threads/${id}/${action}`, { requestId: nextRequestId(), ...body });
  const card = async (id: string) =>
    (await app.trees.parts().readModel.header(id))?.grow?.pendingCompletion;
  const turnEnded = (id: string) =>
    vi.waitFor(() => expect(records().getThread(id)?.lastTurn?.state.kind).toBe("completed"));

  it("ends the driver the user confirms, and new work takes the card away", async () => {
    app.fake.script([proposing("Dark mode shipped.")]);
    const id = await startDriver();
    await turnEnded(id);
    expect(await card(id)).toEqual({ summary: "Dark mode shipped." });
    expect(records().getThread(id)?.lifecycle).toBe("active");

    expect((await post(id, "feature-complete", { requestId: "yes" })).status).toBe(200);
    expect(records().getThread(id)?.lifecycle).toBe("completed");
    expect(await card(id)).toBeUndefined();
    expect((await post(id, "feature-complete", { requestId: "yes" })).status).toBe(200);
    expect((await post(id, "feature-complete")).status).toBe(200);

    expect((await post(id, "reopen")).status).toBe(200);
    expect(records().getThread(id)?.lifecycle).toBe("active");
    expect(await card(id)).toBeUndefined();
  });

  it("refuses a driver that proposed nothing", async () => {
    const id = await startDriver();
    await turnEnded(id);
    expect((await post(id, "feature-complete")).status).toBe(409);
    expect((await post("nope", "feature-complete")).status).toBe(404);
    expect(records().getThread(id)?.lifecycle).toBe("active");
  });
});
