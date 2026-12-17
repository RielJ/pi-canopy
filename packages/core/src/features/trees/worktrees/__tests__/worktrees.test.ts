import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createWorktreeFixture, type WorktreeFixture } from "./worktree-testing";
import { shortThreadId, threadSlug } from "../worktrees";

let fx: WorktreeFixture;

beforeEach(async () => {
  fx = await createWorktreeFixture();
});
afterEach(() => fx.close());

describe("threadSlug", () => {
  it("makes a short ASCII slug", () => {
    expect(threadSlug("Port the  Trees!")).toBe("port-the-trees");
    expect(threadSlug("Café ☕")).toBe("cafe");
    expect(threadSlug("🌲")).toBe("thread");
  });
});

describe("Worktrees.ensure", () => {
  it("adds an edit worktree on its own branch at the base commit and records it", async () => {
    const made = await fx.worktrees.ensure({ threadId: fx.headId, kind: "build" });
    if (made.kind !== "ready") throw new Error(made.message);
    const name = `port-the-trees-${shortThreadId(fx.headId)}`;
    expect(made.path).toBe(join(fx.dataDir, "worktrees", fx.headId, name));
    expect(made.branch).toBe(`pi-canopy/${name}`);
    expect(made.created).toBe(true);
    expect(existsSync(join(made.path, "README.md"))).toBe(true);
    expect(fx.repo.git("-C", made.path, "rev-parse", "HEAD").trim()).toBe(fx.baseSha);
    expect(fx.repo.git("-C", made.path, "branch", "--show-current").trim()).toBe(made.branch);

    expect(fx.worktreeRecords.get({ threadId: fx.headId, kind: "build" })).toEqual({
      threadId: fx.headId,
      kind: "build",
      treeId: fx.headId,
      path: made.path,
      repoPath: fx.repo.path,
      branch: made.branch,
      baseSha: fx.baseSha,
      createdAt: fx.clock.now,
      touchedAt: fx.clock.now,
      landedAt: null,
      removedAt: null,
      keptReason: null,
    });
    expect(fx.records.getThread(fx.headId)?.worktreePath).toBe(made.path);
  });

  it("returns the same folder on a second call and changes nothing", async () => {
    const first = await fx.worktrees.ensure({ threadId: fx.headId, kind: "build" });
    await fx.repo.write("ignored-by-main.txt", "x");
    const second = await fx.worktrees.ensure({ threadId: fx.headId, kind: "build" });
    if (first.kind !== "ready" || second.kind !== "ready") throw new Error("not ready");
    expect(second.path).toBe(first.path);
    expect(second.branch).toBe(first.branch);
    expect(second.created).toBe(false);
    expect(fx.worktreeRecords.list()).toHaveLength(1);
  });

  it("gives two concurrent callers one folder", async () => {
    const [a, b] = await Promise.all([
      fx.worktrees.ensure({ threadId: fx.headId, kind: "build" }),
      fx.worktrees.ensure({ threadId: fx.headId, kind: "build" }),
    ]);
    if (a.kind !== "ready" || b.kind !== "ready") throw new Error("not ready");
    expect(a.path).toBe(b.path);
    expect(fx.worktreeRecords.list()).toHaveLength(1);
  });

  it("adds a scratch worktree detached at the base commit", async () => {
    const made = await fx.worktrees.ensure({ threadId: fx.headId, kind: "scratch" });
    if (made.kind !== "ready") throw new Error(made.message);
    expect(made.path).toBe(join(fx.dataDir, "scratch", fx.headId, fx.headId));
    expect(made.branch).toBeNull();
    expect(fx.repo.git("-C", made.path, "rev-parse", "HEAD").trim()).toBe(fx.baseSha);
    expect(fx.repo.git("-C", made.path, "branch", "--show-current").trim()).toBe("");
  });

  it("starts from another branch when asked", async () => {
    fx.repo.git("checkout", "--quiet", "-b", "feature");
    await fx.repo.write("feature.txt", "f\n");
    const featureSha = fx.repo.commit("feature");
    fx.repo.git("checkout", "--quiet", "main");
    const made = await fx.worktrees.ensure({
      threadId: fx.headId,
      kind: "edit",
      base: "feature",
    });
    if (made.kind !== "ready") throw new Error(made.message);
    expect(existsSync(join(made.path, "feature.txt"))).toBe(true);
    expect(made.record.baseSha).toBe(featureSha);
  });

  it("builds a worktree for a thread whose records are not written yet", async () => {
    const made = await fx.worktrees.ensure({
      threadId: "t-new",
      kind: "build",
      context: {
        treeId: "t-new",
        title: "Fresh",
        repo: { path: fx.repo.path, baseBranch: "main", baseSha: fx.baseSha },
      },
    });
    if (made.kind !== "ready") throw new Error(made.message);
    expect(existsSync(made.path)).toBe(true);
    expect(fx.worktreeRecords.get({ threadId: "t-new", kind: "build" })?.path).toBe(made.path);
  });

  it("fails with a message for an unknown thread or branch", async () => {
    expect(await fx.worktrees.ensure({ threadId: "nope", kind: "build" })).toEqual({
      kind: "failed",
      message: "No thread nope.",
    });
    const missing = await fx.worktrees.ensure({
      threadId: fx.headId,
      kind: "build",
      base: "ghost",
    });
    expect(missing).toMatchObject({ kind: "failed" });
    expect(fx.worktreeRecords.list()).toEqual([]);
  });

  it("repairs a worktree whose folder was deleted by hand", async () => {
    const first = await fx.worktrees.ensure({ threadId: fx.headId, kind: "build" });
    if (first.kind !== "ready") throw new Error(first.message);
    const { rm } = await import("node:fs/promises");
    await rm(first.path, { recursive: true });
    const again = await fx.worktrees.ensure({ threadId: fx.headId, kind: "build" });
    if (again.kind !== "ready") throw new Error(again.message);
    expect(again.created).toBe(true);
    expect(existsSync(join(again.path, "README.md"))).toBe(true);
  });
});
