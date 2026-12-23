/** Another thread takes the task while the new head gets its session and worktree. */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ApiErrorSchema } from "@pi-canopy/shared/errors";
import { TaskResponseSchema } from "@pi-canopy/shared/tasks/task-requests";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  bootTasks,
  nextRequestId,
  startThread,
  type TasksTestServer,
} from "@/features/tasks/testing";
import type { SessionId } from "@/features/harness/port/ids";
import { runGit } from "@/lib/git/run-git";
import { createTempRepo, removeDir, tempDir } from "@/lib/git/testing/temp-repo";

let dir: string;
let app: TasksTestServer;

beforeEach(async () => {
  dir = await tempDir("pi-canopy-lost-take-");
  const repo = await createTempRepo(join(dir, "work", "repo"));
  await repo.write("README.md", "one\n");
  repo.commit("first");
  app = await bootTasks({ dir, repoPath: repo.path, defaultMode: "build" });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await app.server.close();
  await removeDir(dir);
});

async function git(...args: string[]): Promise<string> {
  const result = await runGit({ cwd: app.repoPath, args });
  if (result.kind !== "ok") throw new Error(`git ${args.join(" ")} failed`);
  return result.stdout;
}

/** Another thread takes the task while the head's session starts; the request then fails. */
async function loseTake() {
  const other = await startThread({ app });
  const worktreesBefore = await git("worktree", "list", "--porcelain");
  const branchesBefore = await git("branch", "--list");
  const made = await app.call("POST", `/projects/${app.projectId}/tasks`, {
    requestId: nextRequestId(),
    text: "Graph cards overlap",
  });
  const { task } = TaskResponseSchema.parse(made.json);
  const start = app.fake.start.bind(app.fake);
  let cwd = "";
  let sessionId: SessionId | undefined;
  vi.spyOn(app.fake, "start").mockImplementation(async (request) => {
    cwd = request.cwd;
    expect(existsSync(cwd)).toBe(true);
    expect(app.tasks.service().takeTask({ taskId: task.id, threadId: other }).kind).toBe("ok");
    const started = await start(request);
    if (started.ok) sessionId = started.value;
    return started;
  });
  const res = await app.call("POST", "/roots", {
    requestId: nextRequestId(),
    repoPath: app.repoPath,
    projectId: app.projectId,
    task: { from: "existing", taskId: task.id },
  });

  expect(res.status).toBe(409);
  expect(ApiErrorSchema.parse(res.json).error.code).toBe("task_taken");
  if (sessionId === undefined) throw new Error("no session started");
  return { cwd, sessionId, worktreesBefore, branchesBefore };
}

it("removes the new head's session, worktree and branch, and answers with the take's error", async () => {
  const { cwd, sessionId, worktreesBefore, branchesBefore } = await loseTake();

  expect(
    await app.fake.attach({
      sessionId,
      tools: [],
      guard: { folder: cwd, writes: true },
      process: "shared",
    }),
  ).toEqual({
    ok: false,
    error: { kind: "unknown_session" },
  });
  expect(cwd).not.toBe(app.repoPath);
  expect(existsSync(cwd)).toBe(false);
  expect(await git("worktree", "list", "--porcelain")).toBe(worktreesBefore);
  expect(await git("branch", "--list")).toBe(branchesBefore);
  expect(app.trees.parts().records.listTrees()).toHaveLength(1);
});

it("still answers with the take's error, and removes the worktree, when the discard fails", async () => {
  const discard = vi.spyOn(app.fake, "discard").mockRejectedValue(new Error("host broke"));
  const { cwd } = await loseTake();

  expect(discard).toHaveBeenCalledOnce();
  expect(existsSync(cwd)).toBe(false);
});
