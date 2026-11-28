import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildLocation } from "@/features/build/naming";
import { createFixture, type Fixture, tempDir } from "@/features/build/testing/git-fixture";
import { ensureWorktree } from "@/features/build/worktrees";
import { shelveWorktree, WIP_SUBJECT, WIP_TRAILER } from "./close-git";

// Real git processes, several per test (F37).
vi.setConfig({ testTimeout: 30_000 });

let root: string;
let repo: Fixture;
let baseSha: string;

beforeEach(async () => {
  root = await tempDir("canopy-close-git-");
  repo = await createFixture(join(root, "repo"));
  await repo.write("shared.txt", "one\n");
  baseSha = repo.commit("base");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function worktree(threadId: string, title: string) {
  const location = buildLocation({ dataDir: join(root, "data"), rootId: "1", threadId, title });
  if (location.kind !== "ok") throw new Error(location.message);
  const ready = await ensureWorktree({
    repoPath: repo.path,
    path: location.path,
    branch: location.branch,
    base: "main",
    dependencies: [],
  });
  if (ready.kind !== "ready") throw new Error(`worktree: ${ready.kind}`);
  return location;
}

async function put(worktreePath: string, file: string, content: string): Promise<void> {
  const target = join(worktreePath, file);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, content);
}

const tip = (ref: string) => repo.git("rev-parse", ref).trim();
const branchExists = (branch: string) =>
  repo.git("branch", "--list", branch).trim().endsWith(branch);
const worktreePaths = () =>
  repo
    .git("worktree", "list", "--porcelain")
    .split("\n")
    .filter((line) => line.startsWith("worktree "));

describe("shelveWorktree", () => {
  it("commits a dirty worktree's work with the trailer, removes it and keeps the branch", async () => {
    const { path, branch } = await worktree("12", "Add OAuth");
    await put(path, "shared.txt", "one\nedited\n");
    await put(path, "new/untracked.txt", "fresh\n");

    const shelved = await shelveWorktree({ repoPath: repo.path, path });

    expect(shelved.kind).toBe("ok");
    if (shelved.kind !== "ok") return;
    expect(shelved.removed).toBe(true);
    expect(shelved.wip).toBe(tip(branch));
    expect(existsSync(path)).toBe(false);
    expect(worktreePaths()).toHaveLength(1);
    expect(branchExists(branch)).toBe(true);
    const message = repo.git("log", "-1", "--format=%B", branch);
    expect(message.split("\n")[0]).toBe(WIP_SUBJECT);
    expect(
      repo.git("log", "-1", "--format=%(trailers:key=Canopy-WIP,valueonly)", branch).trim(),
    ).toBe("close");
    expect(message).toContain(WIP_TRAILER);
    expect(repo.git("show", `${branch}:shared.txt`)).toBe("one\nedited\n");
    expect(repo.git("show", `${branch}:new/untracked.txt`)).toBe("fresh\n");
    expect(tip(`${branch}~1`)).toBe(baseSha);
  });

  it("makes no commit for a clean worktree, and is a no-op once it is gone", async () => {
    const { path, branch } = await worktree("13", "Clean");

    const first = await shelveWorktree({ repoPath: repo.path, path });
    expect(first).toEqual({ kind: "ok", wip: undefined, removed: true });
    expect(tip(branch)).toBe(baseSha);

    const again = await shelveWorktree({ repoPath: repo.path, path });
    expect(again).toEqual({ kind: "ok", wip: undefined, removed: false });
    expect(branchExists(branch)).toBe(true);
  });

  it("keeps a dirty worktree when asked for clean only", async () => {
    const { path, branch } = await worktree("14", "Integration");
    await put(path, "shared.txt", "half merged\n");

    const shelved = await shelveWorktree({ repoPath: repo.path, path, onlyWhenClean: true });

    expect(shelved.kind).toBe("failed");
    expect(existsSync(path)).toBe(true);
    expect(tip(branch)).toBe(baseSha);
  });

  it("lets the next build recreate the worktree from the kept branch, WIP included", async () => {
    const { path, branch } = await worktree("15", "Resume");
    await put(path, "shared.txt", "wip\n");
    const shelved = await shelveWorktree({ repoPath: repo.path, path });
    if (shelved.kind !== "ok" || shelved.wip === undefined) throw new Error("no WIP commit");

    const again = await ensureWorktree({
      repoPath: repo.path,
      path,
      branch,
      base: "main",
      dependencies: [],
    });

    expect(again.kind).toBe("ready");
    expect(await readFile(join(path, "shared.txt"), "utf8")).toBe("wip\n");
    expect(tip(branch)).toBe(shelved.wip);
  });
});
