import { rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createFixture, type Fixture, tempDir } from "@/features/build/testing/git-fixture";
import { mergeBaseIntoTree } from "./base-drift";
import { createLandingLocks } from "./landing";

const FEATURE = "canopy/feat";

let dir: string | undefined;

afterEach(async () => {
  if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

/** A repo on its base branch, plus the tree branch with one commit of its own. */
async function setUp(): Promise<{ repo: Fixture; base: string; node: Fixture }> {
  dir = await tempDir("base-drift-");
  const repo = await createFixture(join(dir, "repo"));
  await repo.write("shared.txt", "one\n");
  repo.commit("init");
  const base = repo.git("rev-parse", "--abbrev-ref", "HEAD").trim();
  repo.git("branch", FEATURE);
  const path = join(dir, "worktrees", "node");
  repo.git("worktree", "add", "--quiet", "-b", "canopy/node", path, FEATURE);
  const worktree = await createFixture(path, { existing: true });
  await worktree.write("src/a.ts", "a\n");
  repo.git("branch", "--force", FEATURE, worktree.commit("node work"));
  return { repo, base, node: worktree };
}

const tip = (repo: Fixture) => repo.git("rev-parse", FEATURE).trim();

function merge(repo: Fixture, base: string) {
  return mergeBaseIntoTree({
    target: { repoPath: repo.path, branch: FEATURE },
    base,
    locks: createLandingLocks(),
  });
}

describe("mergeBaseIntoTree (U4b base drift)", () => {
  it("does nothing when the tree branch already contains base", async () => {
    const { repo, base } = await setUp();
    const before = tip(repo);
    expect(await merge(repo, base)).toEqual({ kind: "up_to_date" });
    expect(tip(repo)).toBe(before);
  });

  it("merges a clean base into the tree branch with no worktree", async () => {
    const { repo, base } = await setUp();
    await repo.write("docs.md", "main moved\n");
    const baseSha = repo.commit("main work");
    const before = tip(repo);
    const result = await merge(repo, base);
    expect(result).toMatchObject({ kind: "merged" });
    const after = tip(repo);
    expect(result).toEqual({ kind: "merged", sha: after });
    expect(repo.git("rev-list", "--parents", "-n", "1", after).trim().split(" ").slice(1)).toEqual([
      before,
      baseSha,
    ]);
    expect(repo.git("show", `${FEATURE}:docs.md`)).toBe("main moved\n");
    expect(repo.git("show", `${FEATURE}:src/a.ts`)).toBe("a\n");
  });

  it("reports a conflict and leaves the tree branch where it was", async () => {
    const { repo, base, node } = await setUp();
    await node.write("shared.txt", "tree\n");
    repo.git("branch", "--force", FEATURE, node.commit("tree edit"));
    await repo.write("shared.txt", "main\n");
    repo.commit("main edit");
    const before = tip(repo);
    expect(await merge(repo, base)).toEqual({ kind: "conflict", files: ["shared.txt"] });
    expect(tip(repo)).toBe(before);
  });

  it("refuses to move a tree branch some worktree has checked out", async () => {
    const { repo, base } = await setUp();
    await repo.write("docs.md", "main moved\n");
    repo.commit("main work");
    const path = join(dir ?? "", "worktrees", "integration");
    repo.git("worktree", "add", "--quiet", path, FEATURE);
    const before = tip(repo);
    expect(await merge(repo, base)).toMatchObject({ kind: "checked_out" });
    expect(tip(repo)).toBe(before);
  });
});
