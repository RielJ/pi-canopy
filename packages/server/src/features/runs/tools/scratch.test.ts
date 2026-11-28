/** The scratch worktree follows the commit its thread's read tools see (feature branch, build branch). */
import { execFileSync } from "node:child_process";
import { access, mkdir, symlink, writeFile } from "node:fs/promises";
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
  it("moves a reused worktree to a newer commit and says so", async () => {
    const worktrees = createScratchWorktrees({ dataDir: join(dir, "data") });
    const target = { repoPath: repo.path, rootId: "r1", threadId: "t1" };
    const first = await worktrees.ensure({ ...target, commit: base }, ctx);
    expect(first).toMatchObject({ ok: true, created: true });

    const again = await worktrees.ensure({ ...target, commit: newer }, ctx);
    if (!again.ok) throw new Error(again.reason);
    expect(again.created).toBe(false);
    expect(again.notice).toBe(`[scratch worktree moved to ${newer.slice(0, 7)}]`);
    expect(headOf(again.path)).toBe(newer);

    const same = await worktrees.ensure({ ...target, commit: newer }, ctx);
    expect(same).toEqual({ ok: true, path: worktrees.pathFor(target), created: false });
  });

  it("moves across a restart (a fresh ScratchWorktrees over the same data dir)", async () => {
    const dataDir = join(dir, "data2");
    const target = { repoPath: repo.path, rootId: "r1", threadId: "t2" };
    await createScratchWorktrees({ dataDir }).ensure({ ...target, commit: base }, ctx);
    const reopened = await createScratchWorktrees({ dataDir }).ensure(
      { ...target, commit: newer },
      ctx,
    );
    if (!reopened.ok) throw new Error(reopened.reason);
    expect(reopened.created).toBe(false);
    expect(headOf(reopened.path)).toBe(newer);
  });

  it("drops edits and untracked files on a move but keeps ignored ones", async () => {
    const app = await createTempRepo(join(dir, "keep"));
    await app.write(".gitignore", "node_modules\n");
    await app.write("a.txt", "one\n");
    const one = app.commit("one");
    await app.write("a.txt", "two\n");
    const two = app.commit("two");
    const worktrees = createScratchWorktrees({ dataDir: join(dir, "data-keep") });
    const target = { repoPath: app.path, rootId: "r1", threadId: "t4" };
    const created = await worktrees.ensure({ ...target, commit: one }, ctx);
    if (!created.ok) throw new Error(created.reason);
    await writeFile(join(created.path, "a.txt"), "edited by a test run\n");
    await writeFile(join(created.path, "generated.txt"), "left by a run\n");
    await mkdir(join(created.path, "node_modules"));
    await writeFile(join(created.path, "node_modules", "dep.js"), "\n");

    const moved = await worktrees.ensure({ ...target, commit: two }, ctx);
    if (!moved.ok) throw new Error(moved.reason);
    expect(headOf(moved.path)).toBe(two);
    expect(
      execFileSync("git", ["status", "--porcelain"], { cwd: moved.path, encoding: "utf8" }),
    ).toBe("");
    await expect(access(join(moved.path, "generated.txt"))).rejects.toThrow(/ENOENT/);
    await access(join(moved.path, "node_modules", "dep.js"));
  });

  it("keeps a linked node_modules on a move when .gitignore names only directories", async () => {
    // `node_modules/` matches directories, and git sees a symlink as a file, so `git clean -fd`
    // deleted the link `scratch-deps` made (tree 841's check lost its dependencies this way).
    const app = await createTempRepo(join(dir, "link"));
    await app.write(".gitignore", "node_modules/\n");
    await app.write("pkg/a.txt", "one\n");
    const one = app.commit("one");
    await app.write("pkg/a.txt", "two\n");
    const two = app.commit("two");
    const worktrees = createScratchWorktrees({ dataDir: join(dir, "data-link") });
    const target = { repoPath: app.path, rootId: "r1", threadId: "t5" };
    const created = await worktrees.ensure({ ...target, commit: one }, ctx);
    if (!created.ok) throw new Error(created.reason);
    const shared = join(dir, "link-deps");
    await mkdir(shared);
    await writeFile(join(shared, "dep.js"), "\n");
    await symlink(shared, join(created.path, "node_modules"), "dir");
    await symlink(shared, join(created.path, "pkg", "node_modules"), "dir");
    await writeFile(join(created.path, "generated.txt"), "left by a run\n");

    const moved = await worktrees.ensure({ ...target, commit: two }, ctx);
    if (!moved.ok) throw new Error(moved.reason);
    await access(join(moved.path, "node_modules", "dep.js"));
    await access(join(moved.path, "pkg", "node_modules", "dep.js"));
    await expect(access(join(moved.path, "generated.txt"))).rejects.toThrow(/ENOENT/);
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

  it("reinstalls on a move only when a lockfile changed", async () => {
    const app = await createTempRepo(join(dir, "lock"));
    await app.write("package.json", "{}");
    await app.write("pnpm-lock.yaml", "lockfileVersion: '9.0'\n");
    const first = app.commit("first");
    await app.write("src.ts", "export {};\n");
    const sourceOnly = app.commit("source only");
    await app.write("pnpm-lock.yaml", "lockfileVersion: '9.0'\n# a new dependency\n");
    const newLock = app.commit("new lock");
    const installs: string[] = [];
    const worktrees = createScratchWorktrees({
      dataDir: join(dir, "data-lock"),
      runInstall: async ({ cwd }) => {
        installs.push(cwd);
        return { ok: true };
      },
    });
    const target = { repoPath: app.path, rootId: "r1", threadId: "t5" };
    await worktrees.ensure({ ...target, commit: first }, ctx);
    await worktrees.ensure({ ...target, commit: sourceOnly }, ctx);
    expect(installs).toHaveLength(1);

    const relocked = await worktrees.ensure({ ...target, commit: newLock }, ctx);
    expect(relocked).toMatchObject({
      ok: true,
      created: false,
      notice:
        `[scratch worktree moved to ${newLock.slice(0, 7)}, ` +
        "lockfile changed; dependencies installed offline with pnpm]",
    });
    expect(installs).toHaveLength(2);
  });
});
