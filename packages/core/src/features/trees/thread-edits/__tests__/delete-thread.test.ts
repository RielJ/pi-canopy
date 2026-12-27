/** Deleting nodes and trees over HTTP, on a real git repo and the fake harness. */
import { existsSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ensureWorkFolder } from "@pi-canopy/host/protocol/work-folders";
import { afterEach, expect, it } from "vitest";
import { runGit } from "@/lib/git/run-git";
import {
  createRouteFixture,
  errorOf,
  eventually,
  HOLD,
  type RouteFixture,
  turn,
} from "../../__tests__/route-testing";
import { shortThreadId } from "../../worktrees/worktrees";

let fx: RouteFixture;
afterEach(() => fx.close());

const remove = (id: string, confirm: string, body: Record<string, unknown> = {}) =>
  fx.write("DELETE", `/threads/${id}`, { confirm, ...body });

/** A started child whose first turn is held, with an uncommitted file; its folder and branch. */
async function working(id: string, parentId = fx.headId) {
  fx.child(id, { parentId });
  fx.fake.script([turn(HOLD)]);
  expect((await fx.write("POST", `/threads/${id}/start`)).status).toBe(200);
  await eventually(() => expect(fx.messages(id)).toHaveLength(1));
  const path = fx.thread(id).worktreePath;
  if (path === null) throw new Error(`${id} has no worktree`);
  await writeFile(join(path, `${id}.txt`), `${id}\n`);
  return { path, branch: await git(path, "branch", "--show-current") };
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  const result = await runGit({ cwd, args });
  if (result.kind !== "ok") throw new Error(`git ${args.join(" ")} failed`);
  return result.stdout.trim();
}

it("deletes a node and what is below it, and keeps their work on their branches", async () => {
  fx = await createRouteFixture();
  const a = await working("a");
  const below = await working("below", "a");
  const { sessionId } = fx.session("a");
  expect((await remove("a", "a", { requestId: "same" })).status).toBe(200);

  for (const id of ["a", "below"]) expect(fx.records.getThread(id)).toBeUndefined();
  expect(fx.records.getThread(fx.headId)).toBeDefined();
  for (const { path } of [a, below]) expect(existsSync(path)).toBe(false);
  expect(await git(fx.repo.path, "show", `${a.branch}:a.txt`)).toBe("a");
  expect(await git(fx.repo.path, "show", `${below.branch}:below.txt`)).toBe("below");
  expect(await fx.fake.activity({ sessionId })).toMatchObject({ value: { kind: "idle" } });
  // Again, after the node is gone.
  expect((await remove("a", "a", { requestId: "same" })).status).toBe(200);
  expect((await remove("a", "a")).status).toBe(404);
});

it("answers a repeated delete that a crash cut off right after the node was gone", async () => {
  fx = await createRouteFixture();
  await working("a");
  // A listener runs once the delete is committed; nothing after its throw runs, as in a crash.
  let crashes = 0;
  fx.records.onChange(({ id }) => {
    if (id !== "a" || fx.records.getThread("a") !== undefined) return;
    crashes += 1;
    throw new Error("crash");
  });
  expect((await remove("a", "a", { requestId: "same" })).status).toBe(500);
  expect(crashes).toBe(1);
  expect(fx.records.getThread("a")).toBeUndefined();

  expect((await remove("a", "a", { requestId: "same" })).status).toBe(200);
  expect((await remove("a", "a")).status).toBe(404);
});

it("changes nothing when the title does not match", async () => {
  fx = await createRouteFixture();
  const { path } = await working("a");
  const refused = await remove("a", "A");
  expect(refused.status).toBe(400);
  expect(errorOf(refused.json).message).toContain('"a"');
  expect(fx.thread("a").lifecycle).toBe("active");
  expect(existsSync(path)).toBe(true);
});

it("deletes the tree with its head", async () => {
  fx = await createRouteFixture();
  const { path, branch } = await working("a");
  expect((await remove(fx.headId, "Port it")).status).toBe(200);
  expect(fx.records.getTree(fx.headId)).toBeUndefined();
  expect(fx.records.listThreads({ archived: true })).toEqual([]);
  expect(existsSync(path)).toBe(false);
  expect(await git(fx.repo.path, "show", `${branch}:a.txt`)).toBe("a");
});

it("deletes the head's temporary files and the tree's shared files with the tree", async () => {
  fx = await createRouteFixture();
  const place = { checkout: fx.repo.path, name: shortThreadId(fx.headId) };
  for (const area of ["tmp", "shared"] as const) {
    const made = await ensureWorkFolder({ ...place, area }, { create: true });
    if (made.kind !== "ready") throw new Error("no folder");
  }
  expect((await remove(fx.headId, "Port it")).status).toBe(200);
  expect(existsSync(join(fx.repo.path, ".canopy"))).toBe(false);
});

it("starts the sibling that waited for the node", async () => {
  fx = await createRouteFixture();
  await working("a");
  fx.child("b", { dependsOn: ["a"] });
  expect((await remove("a", "a")).status).toBe(200);
  await eventually(() => expect(fx.messages("b")).toContain("Do b."));
  expect(fx.thread("b").dependsOn).toEqual([]);
});

it("passes a question to the node on to the one above it", async () => {
  fx = await createRouteFixture();
  await working("a");
  await working("b");
  fx.records.batch(() =>
    fx.nodes.asks.send({ threadId: "b", to: "a", kind: "code", question: "Which one?" }),
  );
  expect(fx.nodes.asks.owesAnswer("a")).toBe(true);
  expect((await remove("a", "a")).status).toBe(200);
  expect(fx.nodes.asks.owesAnswer("a")).toBe(false);
  expect(fx.nodes.asks.owesAnswer(fx.headId)).toBe(true);
});

it("deletes a node whose worktree cannot be removed, and keeps the folder's record", async () => {
  fx = await createRouteFixture();
  const { path } = await working("a");
  // Git no longer sees a worktree there, so nothing can be committed.
  await rm(join(path, ".git"));
  expect((await remove("a", "a")).status).toBe(200);
  expect(fx.records.getThread("a")).toBeUndefined();
  expect(existsSync(join(path, "a.txt"))).toBe(true);
  const record = fx.lifecycle.worktrees.recordOf({ threadId: "a", kind: "edit" });
  expect(record).toMatchObject({ removedAt: null });
});

it("keeps a folder whose work could not be committed, also at the next startup sweep", async () => {
  fx = await createRouteFixture();
  const { path } = await working("a");
  // `git status` still reads the worktree, but `git add` cannot write.
  await writeFile(await git(path, "rev-parse", "--git-path", "index.lock"), "");
  expect((await remove("a", "a")).status).toBe(200);
  await fx.lifecycle.cleanup.sweep();
  expect(fx.lifecycle.worktrees.recordOf({ threadId: "a", kind: "edit" })).toMatchObject({
    removedAt: null,
    keptReason: expect.stringContaining("a.txt"),
  });
  expect(existsSync(join(path, "a.txt"))).toBe(true);
});
