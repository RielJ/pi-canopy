/**
 * `POST /roots/:id/cleanup` on a real repo. This deletes branches, so every case also checks where
 * the content is afterwards.
 */
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CleanupFeatureResultSchema } from "@pi-canopy/shared/grow/grow";
import { afterEach, expect, it } from "vitest";
import {
  createBuildFixture,
  errorOf,
  HOLD,
  type RouteFixture,
  turn,
} from "../../__tests__/route-testing";

let fx: RouteFixture;
afterEach(() => fx.close());

let requests = 0;
const post = (route: string, body: object = {}) =>
  fx.call("POST", `/roots/${fx.headId}/${route}`, { requestId: `r-${++requests}`, ...body });

async function cleanUp(body: object = {}) {
  const res = await post("cleanup", body);
  expect(res.status).toBe(200);
  return CleanupFeatureResultSchema.parse(res.json);
}

async function worktree(threadId = fx.headId, kind: "build" | "edit" = "build") {
  const made = await fx.lifecycle.worktrees.ensure({ threadId, kind });
  if (made.kind !== "ready" || made.branch === null) throw new Error("no worktree");
  return { path: made.path, branch: made.branch };
}

async function commit(path: string, file: string, text = `${file}\n`) {
  await writeFile(join(path, file), text);
  fx.repo.git("-C", path, "add", "-A");
  fx.repo.git("-C", path, "commit", "--quiet", "--no-gpg-sign", "-m", file);
}

const merge = async () => expect((await post("merge-feature")).status).toBe(200);
const hasBranch = (name: string) => fx.repo.git("branch", "--list", name).trim() !== "";
const inBase = (file: string) => fx.repo.git("show", `main:${file}`);

it("removes the worktree and the branch the squash took, and can be repeated", async () => {
  fx = await createBuildFixture();
  const head = await worktree();
  await commit(head.path, "a.ts");
  await merge();
  expect(await cleanUp()).toEqual({
    cleanup: "done",
    removedWorktrees: [head.path],
    deletedBranches: [head.branch],
    unmergedBranches: [],
  });
  expect([existsSync(head.path), hasBranch(head.branch)]).toEqual([false, false]);
  expect(inBase("a.ts")).toBe("a.ts\n");
  expect(await cleanUp()).toMatchObject({ removedWorktrees: [], deletedBranches: [] });

  // A head that works again starts from the merged work.
  const again = await worktree();
  expect(await readFile(join(again.path, "a.ts"), "utf8")).toBe("a.ts\n");
});

it("answers 409 before the merge, and 404 for no tree", async () => {
  fx = await createBuildFixture();
  const head = await worktree();
  await commit(head.path, "a.ts");
  for (const body of [{}, { keep: true }]) {
    expect((await post("cleanup", body)).status).toBe(409);
  }
  expect(fx.repo.git("show", `${head.branch}:a.ts`)).toBe("a.ts\n");
  expect((await fx.call("POST", "/roots/nope/cleanup", { requestId: "r-none" })).status).toBe(404);
});

it("deletes nothing with keep", async () => {
  fx = await createBuildFixture();
  const head = await worktree();
  await commit(head.path, "a.ts");
  await merge();
  expect(await cleanUp({ keep: true })).toEqual({
    cleanup: "kept",
    removedWorktrees: [],
    deletedBranches: [],
    unmergedBranches: [],
  });
  expect([existsSync(head.path), hasBranch(head.branch)]).toEqual([true, true]);
});

it("keeps a branch that moved after the merge", async () => {
  fx = await createBuildFixture();
  const head = await worktree();
  await commit(head.path, "a.ts");
  await merge();
  await commit(head.path, "later.ts");
  expect(await cleanUp()).toMatchObject({
    removedWorktrees: [],
    deletedBranches: [],
    unmergedBranches: [head.branch],
  });
  expect(fx.repo.git("show", `${head.branch}:later.ts`)).toBe("later.ts\n");
});

it("keeps a worktree with uncommitted files, and its branch", async () => {
  fx = await createBuildFixture();
  const head = await worktree();
  await commit(head.path, "a.ts");
  await merge();
  await writeFile(join(head.path, "draft.ts"), "draft\n");
  expect(await cleanUp()).toMatchObject({ deletedBranches: [], unmergedBranches: [head.branch] });
  expect(await readFile(join(head.path, "draft.ts"), "utf8")).toBe("draft\n");
  expect(hasBranch(head.branch)).toBe(true);
});

it("keeps the branch of a child that was not in the squash", async () => {
  fx = await createBuildFixture();
  const head = await worktree();
  await commit(head.path, "a.ts");
  fx.records.createThread({
    id: "t-child",
    treeId: fx.headId,
    parentId: fx.headId,
    kind: "side_quest",
    title: "Child",
    mode: "build",
  });
  const child = await worktree("t-child", "edit");
  await commit(child.path, "child.ts");
  await merge();
  expect(await cleanUp()).toMatchObject({
    deletedBranches: [head.branch],
    unmergedBranches: [child.branch],
  });
  expect(fx.repo.git("show", `${child.branch}:child.ts`)).toBe("child.ts\n");
  expect(existsSync(child.path)).toBe(true);
});

it("deletes nothing once base no longer holds the squash commit", async () => {
  fx = await createBuildFixture();
  const head = await worktree();
  await commit(head.path, "a.ts");
  await merge();
  fx.repo.git("reset", "--quiet", "--hard", "HEAD~1");
  expect(await cleanUp()).toMatchObject({ deletedBranches: [], unmergedBranches: [head.branch] });
  expect(fx.repo.git("show", `${head.branch}:a.ts`)).toBe("a.ts\n");
});

it("keeps a branch the user has checked out", async () => {
  fx = await createBuildFixture();
  const head = await worktree();
  await commit(head.path, "a.ts");
  await merge();
  fx.repo.git("checkout", "--quiet", "--ignore-other-worktrees", head.branch);
  expect(await cleanUp()).toMatchObject({ deletedBranches: [], unmergedBranches: [head.branch] });
  expect(hasBranch(head.branch)).toBe(true);
});

it("waits for a command a node left running", async () => {
  fx = await createBuildFixture();
  const head = await worktree();
  await commit(head.path, "a.ts");
  await merge();
  const sessionId = fx.records.getThread(fx.headId)?.sessionId;
  if (sessionId === null || sessionId === undefined) throw new Error("no session");
  fx.fake.setCommandAges({ sessionId, ages: [1000] });
  const res = await post("cleanup");
  expect([res.status, errorOf(res.json).code]).toEqual([409, "tree_busy"]);
  expect(existsSync(head.path)).toBe(true);
});

it("waits while a node runs", async () => {
  fx = await createBuildFixture();
  const head = await worktree();
  await commit(head.path, "a.ts");
  await merge();
  fx.fake.script([turn(HOLD)]);
  await fx.write("POST", `/threads/${fx.headId}/messages`, { text: "go on" });
  const res = await post("cleanup");
  expect([res.status, errorOf(res.json).code]).toEqual([409, "tree_busy"]);
  expect([existsSync(head.path), hasBranch(head.branch)]).toEqual([true, true]);
});
