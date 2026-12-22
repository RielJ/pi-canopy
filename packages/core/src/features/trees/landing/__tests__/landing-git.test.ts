/** Landing a child's branch on its parent's, on real repositories. */
import { existsSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createKeyedLock } from "@/features/harness/pi/keyed-lock";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "@/lib/git/testing/temp-repo";
import { landBranch, mergeBranches } from "../landing-git";

const TARGET = "pi-canopy/lead";

let dir: string;
let repo: TempRepo;
let ownerPath: string;
let base: string;
const lock = createKeyedLock();

beforeEach(async () => {
  dir = await tempDir("pi-canopy-landing-");
  repo = await createTempRepo(join(dir, "repo"));
  await repo.write("shared.txt", "one\n");
  base = repo.commit("first");
  repo.git("branch", TARGET);
  ownerPath = join(dir, "lead");
});
afterEach(() => removeDir(dir));

const checkOutTarget = () => repo.git("worktree", "add", "--quiet", ownerPath, TARGET);
const tipOf = (branch: string) => repo.git("rev-parse", branch).trim();
const show = (branch: string, file: string) => repo.git("show", `${branch}:${file}`);

/** A child's worktree on its own branch, cut from the target. */
function addChild(name: string): string {
  const path = join(dir, name);
  repo.git("worktree", "add", "--quiet", "-b", `pi-canopy/${name}`, path, TARGET);
  return path;
}

const land = (worktree: string) =>
  landBranch({
    worktree,
    target: { repoPath: repo.path, branch: TARGET, ownerPath },
    message: "canopy: child",
    lock,
  });

/** Moves the target without a checkout, as another landing would. */
async function moveTarget(file: string, text: string): Promise<void> {
  const other = addChild("other");
  await writeFile(join(other, file), text);
  expect(await land(other)).toMatchObject({ kind: "landed" });
}

describe("landBranch", () => {
  it("commits what the child left and moves a target nobody has checked out", async () => {
    const child = addChild("a");
    await writeFile(join(child, "a.txt"), "a\n");
    const landed = await land(child);
    expect(landed).toEqual({ kind: "landed", sha: tipOf(TARGET) });
    expect(tipOf("pi-canopy/a")).toBe(tipOf(TARGET));
    expect(show(TARGET, "a.txt")).toBe("a\n");
    expect(tipOf("main")).toBe(base);
    expect(await land(child)).toEqual(landed);
  });

  it("merges a target that moved since the child was cut", async () => {
    const child = addChild("a");
    await writeFile(join(child, "a.txt"), "a\n");
    await moveTarget("other.txt", "other\n");
    expect(await land(child)).toMatchObject({ kind: "landed" });
    expect([show(TARGET, "a.txt"), show(TARGET, "other.txt")]).toEqual(["a\n", "other\n"]);
  });

  it("leaves a conflict to the child and lands once it is resolved", async () => {
    const child = addChild("a");
    await writeFile(join(child, "shared.txt"), "child\n");
    await moveTarget("shared.txt", "other\n");
    const before = tipOf(TARGET);
    expect(await land(child)).toEqual({ kind: "conflict", files: ["shared.txt"] });
    // Not resolved yet: the markers are never committed.
    expect(await land(child)).toEqual({ kind: "conflict", files: ["shared.txt"] });
    expect(tipOf(TARGET)).toBe(before);

    await writeFile(join(child, "shared.txt"), "both\n");
    expect(await land(child)).toMatchObject({ kind: "landed" });
    expect(show(TARGET, "shared.txt")).toBe("both\n");
  });

  it("takes a conflicted file the child deleted as resolved", async () => {
    const child = addChild("a");
    await writeFile(join(child, "shared.txt"), "child\n");
    await moveTarget("shared.txt", "other\n");
    await land(child);
    await rm(join(child, "shared.txt"));
    expect(await land(child)).toMatchObject({ kind: "landed" });
    expect(repo.git("ls-tree", "--name-only", TARGET)).not.toContain("shared.txt");
  });

  it("moves the owner's clean folder with the branch", async () => {
    checkOutTarget();
    const child = addChild("a");
    await writeFile(join(child, "a.txt"), "a\n");
    expect(await land(child)).toMatchObject({ kind: "landed" });
    expect(await readFile(join(ownerPath, "a.txt"), "utf8")).toBe("a\n");
    expect(repo.git("-C", ownerPath, "status", "--porcelain")).toBe("");
  });

  it("moves nothing when the owner's folder has uncommitted changes", async () => {
    checkOutTarget();
    const child = addChild("a");
    await writeFile(join(child, "a.txt"), "a\n");
    await writeFile(join(ownerPath, "draft.txt"), "draft\n");
    expect(await land(child)).toEqual({ kind: "checked_out", path: ownerPath, dirty: true });
    expect(tipOf(TARGET)).toBe(base);
    expect(existsSync(join(ownerPath, "a.txt"))).toBe(false);
    expect(show("pi-canopy/a", "a.txt")).toBe("a\n");
  });

  it("moves nothing when the target is checked out in another folder", async () => {
    repo.git("checkout", "--quiet", TARGET);
    const child = addChild("a");
    await writeFile(join(child, "a.txt"), "a\n");
    expect(await land(child)).toEqual({ kind: "checked_out", path: repo.path, dirty: false });
    expect(tipOf(TARGET)).toBe(base);
  });

  it("keeps both of two landings at once", async () => {
    checkOutTarget();
    const [a, b] = [addChild("a"), addChild("b")];
    await writeFile(join(a, "a.txt"), "a\n");
    await writeFile(join(b, "b.txt"), "b\n");
    const landed = await Promise.all([land(a), land(b)]);
    expect(landed.map((result) => result.kind)).toEqual(["landed", "landed"]);
    expect([show(TARGET, "a.txt"), show(TARGET, "b.txt")]).toEqual(["a\n", "b\n"]);
    expect(repo.git("-C", ownerPath, "status", "--porcelain")).toBe("");
  });

  it("fails when the target branch is gone", async () => {
    const child = addChild("a");
    repo.git("branch", "-D", TARGET);
    expect(await land(child)).toMatchObject({ kind: "failed" });
  });
});

describe("mergeBranches", () => {
  it("holds every branch, and is the base when that already does", async () => {
    for (const name of ["a", "b"]) {
      await writeFile(join(addChild(name), `${name}.txt`), `${name}\n`);
      repo.git("-C", join(dir, name), "add", "-A");
      repo.git("-C", join(dir, name), "commit", "--quiet", "--no-gpg-sign", "-m", name);
    }
    const branches = ["pi-canopy/a", "pi-canopy/b", "pi-canopy/gone"];
    const merged = await mergeBranches({ repoPath: repo.path, base, branches });
    if (merged.kind !== "ok") throw new Error(merged.kind);
    expect([show(merged.sha, "a.txt"), show(merged.sha, "b.txt")]).toEqual(["a\n", "b\n"]);
    expect(await mergeBranches({ repoPath: repo.path, base: merged.sha, branches })).toEqual(
      merged,
    );
  });
});
