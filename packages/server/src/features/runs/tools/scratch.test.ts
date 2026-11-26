/** Task #17(c): the scratch worktree stays pinned to the commit it was created at. */
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CommitSha } from "./git-tree";
import { createScratchWorktrees } from "./scratch";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "./testing/temp-repo";

const ctx = BACKGROUND_CONTEXT;
let dir: string;
let repo: TempRepo;
let base: CommitSha;
let newer: CommitSha;

beforeAll(async () => {
  dir = await tempDir("pi-canopy-scratch-");
  repo = await createTempRepo(join(dir, "repo"));
  await repo.write("a.txt", "base\n");
  base = repo.commit("base");
  await repo.write("a.txt", "newer\n");
  newer = repo.commit("newer");
});

function headOf(path: string): string {
  return execFileSync("git", ["rev-parse", "HEAD"], { cwd: path, encoding: "utf8" }).trim();
}

afterAll(async () => {
  await removeDir(dir);
});

describe("scratch worktree start point", () => {
  it("keeps the first commit when ensure is later called with a newer one", async () => {
    const worktrees = createScratchWorktrees({ dataDir: join(dir, "data") });
    const target = { repoPath: repo.path, rootId: "r1", threadId: "t1" };
    const first = await worktrees.ensure({ ...target, commit: base }, ctx);
    expect(first).toMatchObject({ ok: true, created: true });

    const again = await worktrees.ensure({ ...target, commit: newer }, ctx);
    expect(again).toMatchObject({ ok: true, created: false });
    if (!again.ok) throw new Error(again.reason);
    expect(headOf(again.path)).toBe(base);
  });

  it("keeps the pin across a restart (a fresh ScratchWorktrees over the same data dir)", async () => {
    const dataDir = join(dir, "data2");
    const target = { repoPath: repo.path, rootId: "r1", threadId: "t2" };
    await createScratchWorktrees({ dataDir }).ensure({ ...target, commit: base }, ctx);
    const reopened = await createScratchWorktrees({ dataDir }).ensure(
      { ...target, commit: newer },
      ctx,
    );
    if (!reopened.ok) throw new Error(reopened.reason);
    expect(reopened.created).toBe(false);
    expect(headOf(reopened.path)).toBe(base);
  });
});

describe("scratch worktree dependencies", () => {
  it("installs once on create and tells the model; a reused worktree says nothing", async () => {
    const app = await createTempRepo(join(dir, "app"));
    await app.write("package.json", "{}");
    await app.write("pnpm-lock.yaml", "lockfileVersion: '9.0'\n");
    const commit = app.commit("app");
    const installs: string[] = [];
    const worktrees = createScratchWorktrees({
      dataDir: join(dir, "data3"),
      runInstall: async ({ cwd }) => {
        installs.push(cwd);
        return { ok: true };
      },
    });
    const target = { repoPath: app.path, rootId: "r1", threadId: "t3", commit };
    const first = await worktrees.ensure(target, ctx);
    expect(first).toMatchObject({
      ok: true,
      created: true,
      notice: "[scratch worktree created; dependencies installed offline with pnpm]",
    });
    const again = await worktrees.ensure(target, ctx);
    expect(again).toEqual({ ok: true, path: worktrees.pathFor(target), created: false });
    expect(installs).toEqual([worktrees.pathFor(target)]);
  });
});
