import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "./tools/testing/temp-repo";
import { liveWorktreeOf } from "./preview-target";

let dir: string;
let repo: TempRepo;
let worktree: string;

beforeEach(async () => {
  dir = await tempDir("pi-canopy-preview-target-");
  repo = await createTempRepo(join(dir, "repo"));
  await repo.write("README.md", "hello\n");
  repo.commit("initial");
  worktree = join(dir, "wt");
  repo.git("worktree", "add", "--quiet", "-b", "canopy/build-1", worktree);
});

afterEach(async () => {
  await removeDir(dir);
});

const build = () => ({ branch: "canopy/build-1", worktree, startSha: "abc" });

describe("liveWorktreeOf", () => {
  it("returns an open Build node's worktree while it is on the node's branch", async () => {
    expect(await liveWorktreeOf({ lifecycle: "active", build: build() })).toBe(worktree);
  });

  it("returns a Discuss node's edit worktree", async () => {
    const discussEdit = { worktree, branch: "canopy/build-1", target: "main", forkSha: "abc" };
    expect(await liveWorktreeOf({ lifecycle: "active", discussEdit })).toBe(worktree);
  });

  it("skips a Done, dropped or deleted node", async () => {
    expect(await liveWorktreeOf({ lifecycle: "completed", build: build() })).toBeUndefined();
    expect(await liveWorktreeOf({ lifecycle: "dropped", build: build() })).toBeUndefined();
    expect(
      await liveWorktreeOf({ lifecycle: "active", deletedAt: 1, build: build() }),
    ).toBeUndefined();
  });

  it("skips a worktree that moved to another branch or is gone", async () => {
    repo.git("-C", worktree, "checkout", "--quiet", "-b", "canopy/build-2");
    expect(await liveWorktreeOf({ lifecycle: "active", build: build() })).toBeUndefined();
    const gone = { ...build(), worktree: join(dir, "missing") };
    expect(await liveWorktreeOf({ lifecycle: "active", build: gone })).toBeUndefined();
  });
});
