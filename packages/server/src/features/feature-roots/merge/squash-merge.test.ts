import { rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createFixture, type Fixture, tempDir } from "@/features/build/testing/git-fixture";
import { checkSquash, commitInBase, deleteSquashedBranches, squashIntoBase } from "./squash-merge";

const FEATURE = "canopy/feat";
const NODE = "canopy/node";

let dir: string | undefined;

afterEach(async () => {
  if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

/**
 * A repo on its base branch, the tree branch with two commits, and a node branch holding the
 * first. `detach` leaves the project path on no branch, so base is checked out nowhere.
 */
async function setUp(detach = false): Promise<{ repo: Fixture; base: string; node: Fixture }> {
  dir = await tempDir("squash-merge-");
  const repo = await createFixture(join(dir, "repo"));
  await repo.write("shared.txt", "one\n");
  repo.commit("init");
  const base = repo.git("rev-parse", "--abbrev-ref", "HEAD").trim();
  repo.git("branch", FEATURE);
  const path = join(dir, "worktrees", "node");
  repo.git("worktree", "add", "--quiet", "-b", NODE, path, FEATURE);
  const node = await createFixture(path, { existing: true });
  await node.write("src/a.ts", "a\n");
  repo.git("branch", "--force", FEATURE, node.commit("node work"));
  await node.write("src/b.ts", "b\n");
  node.commit("more work");
  repo.git("branch", "--force", FEATURE, NODE);
  if (detach) repo.git("checkout", "--quiet", "--detach");
  return { repo, base, node };
}

const sha = (repo: Fixture, ref: string) => repo.git("rev-parse", ref).trim();
const exists = (repo: Fixture, branch: string) =>
  repo.git("branch", "--list", branch).trim() !== "";

function squash(repo: Fixture, base: string) {
  return squashIntoBase({
    repoPath: repo.path,
    baseBranch: base,
    featureBranch: FEATURE,
    branches: [NODE, "unrelated"],
    message: "Add a and b\n\nTree summary.",
  });
}

describe("squashIntoBase (U8)", () => {
  it("lands the tree as one commit on base when base is checked out nowhere", async () => {
    const { repo, base } = await setUp(true);
    const before = sha(repo, base);
    const tip = sha(repo, FEATURE);
    const result = await squash(repo, base);
    expect(result).toEqual({
      kind: "squashed",
      commit: sha(repo, base),
      tip,
      branches: { [FEATURE]: tip, [NODE]: tip },
    });
    expect(repo.git("rev-list", "--parents", "-n", "1", base).trim().split(" ").slice(1)).toEqual([
      before,
    ]);
    expect(repo.git("log", "-1", "--format=%B", base).trim()).toBe("Add a and b\n\nTree summary.");
    expect(repo.git("show", `${base}:src/b.ts`)).toBe("b\n");
  });

  it("fast-forwards a clean project checkout and updates its files", async () => {
    const { repo, base } = await setUp();
    const result = await squash(repo, base);
    expect(result).toMatchObject({ kind: "squashed" });
    expect(sha(repo, "HEAD")).toBe(sha(repo, base));
    expect(repo.git("status", "--porcelain").trim()).toBe("");
    expect(repo.git("show", "HEAD:src/a.ts")).toBe("a\n");
  });

  it("refuses a dirty project checkout and leaves base alone", async () => {
    const { repo, base } = await setUp();
    await repo.write("shared.txt", "dirty\n");
    const before = sha(repo, base);
    expect(await squash(repo, base)).toMatchObject({ kind: "refused", files: ["shared.txt"] });
    expect(sha(repo, base)).toBe(before);
  });

  it("reports a conflict with base and changes nothing", async () => {
    const { repo, base, node } = await setUp(true);
    await node.write("shared.txt", "tree\n");
    repo.git("branch", "--force", FEATURE, node.commit("tree edit"));
    repo.git("checkout", "--quiet", base);
    await repo.write("shared.txt", "main\n");
    repo.commit("main edit");
    repo.git("checkout", "--quiet", "--detach");
    const before = sha(repo, base);
    expect(await squash(repo, base)).toEqual({
      kind: "conflict",
      files: ["shared.txt"],
      base: before,
      tip: sha(repo, FEATURE),
    });
    expect(
      await checkSquash({ repoPath: repo.path, baseBranch: base, featureBranch: FEATURE }),
    ).toEqual({ kind: "conflict", files: ["shared.txt"], base: before, tip: sha(repo, FEATURE) });
    expect(sha(repo, base)).toBe(before);
  });

  it("does nothing when base already holds the tree", async () => {
    const { repo, base } = await setUp(true);
    const check = () =>
      checkSquash({ repoPath: repo.path, baseBranch: base, featureBranch: FEATURE });
    expect(await check()).toEqual({ kind: "clean" });
    const result = await squash(repo, base);
    if (result.kind !== "squashed") throw new Error(`expected squashed, got ${result.kind}`);
    expect(
      await commitInBase({ repoPath: repo.path, baseBranch: base, commit: result.commit }),
    ).toBe(true);
    const before = sha(repo, base);
    expect(await squash(repo, base)).toEqual({ kind: "already_merged" });
    expect(await check()).toEqual({ kind: "already_merged" });
    expect(sha(repo, base)).toBe(before);
  });
});

describe("deleteSquashedBranches (U8 cleanup)", () => {
  it("deletes recorded branches but keeps one a worktree holds or one that moved", async () => {
    const { repo, base, node } = await setUp(true);
    const result = await squash(repo, base);
    if (result.kind !== "squashed") throw new Error(`expected squashed, got ${result.kind}`);
    // NODE is still checked out in its worktree.
    const first = await deleteSquashedBranches({
      repoPath: repo.path,
      baseBranch: base,
      squash: result,
    });
    expect(first).toEqual({ deleted: [FEATURE], kept: [NODE] });
    expect(exists(repo, FEATURE)).toBe(false);

    // Freed from its worktree but moved since the squash: kept.
    await node.write("src/c.ts", "c\n");
    node.commit("late work");
    repo.git("worktree", "remove", "--force", node.path);
    const second = await deleteSquashedBranches({
      repoPath: repo.path,
      baseBranch: base,
      squash: result,
    });
    expect(second).toEqual({ deleted: [], kept: [NODE] });
    expect(exists(repo, NODE)).toBe(true);
  });

  it("deletes nothing when base does not contain the squash", async () => {
    const { repo, base } = await setUp(true);
    const result = await squash(repo, base);
    if (result.kind !== "squashed") throw new Error(`expected squashed, got ${result.kind}`);
    repo.git("branch", "--force", base, `${result.commit}~1`);
    const outcome = await deleteSquashedBranches({
      repoPath: repo.path,
      baseBranch: base,
      squash: result,
    });
    expect(outcome).toEqual({ deleted: [], kept: [FEATURE, NODE] });
    expect(exists(repo, FEATURE)).toBe(true);
  });
});
