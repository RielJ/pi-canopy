import { rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createFixture, tempDir, type Fixture } from "@/features/build/testing/git-fixture";
import { fastForwardToTree } from "./reopen-forward";

const FEATURE = "canopy/feat-x";
const NODE = "canopy/node";

let root: string;
let repo: Fixture;
let worktree: string;

beforeEach(async () => {
  root = await tempDir("canopy-ff-");
  repo = await createFixture(join(root, "repo"));
  await repo.write("a.txt", "a\n");
  repo.commit("base");
  repo.git("branch", FEATURE, "main");
  repo.git("branch", NODE, FEATURE);
  worktree = join(root, "wt");
  repo.git("worktree", "add", "--quiet", worktree, NODE);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const tipOf = (ref: string) => repo.git("rev-parse", ref).trim();

/** A sibling's landing: one commit on the feature branch. */
async function siblingLands(file: string): Promise<string> {
  repo.git("switch", "--quiet", FEATURE);
  await repo.write(file, `${file}\n`);
  const sha = repo.commit(`land ${file}`);
  repo.git("switch", "--quiet", "main");
  return sha;
}

describe("fastForwardToTree (U5)", () => {
  it("fast-forwards a landed node's branch to the tree tip", async () => {
    const tip = await siblingLands("b.txt");
    expect(await fastForwardToTree({ worktree, treeBranch: FEATURE })).toBe("forwarded");
    expect(tipOf(NODE)).toBe(tip);
  });

  it("is current when the branch is already at the tip", async () => {
    expect(await fastForwardToTree({ worktree, treeBranch: FEATURE })).toBe("current");
  });

  it("leaves a diverged branch for tree_sync", async () => {
    await siblingLands("b.txt");
    const before = repo.git("-C", worktree, "rev-parse", "HEAD").trim();
    repo.git("-C", worktree, "commit", "--quiet", "--allow-empty", "-m", "own work");
    const own = repo.git("-C", worktree, "rev-parse", "HEAD").trim();
    expect(own).not.toBe(before);
    expect(await fastForwardToTree({ worktree, treeBranch: FEATURE })).toBe("skipped");
    expect(tipOf(NODE)).toBe(own);
  });
});
