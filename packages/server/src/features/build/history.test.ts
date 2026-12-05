import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isCommitSha } from "@/lib/git/commit-sha";
import { buildDiff, isAncestor, mergeConflicts } from "./history";
import { createFixture, tempDir, type Fixture } from "./testing/git-fixture";

let root: string;
let repo: Fixture;
let baseSha: string;

beforeEach(async () => {
  root = await tempDir("canopy-history-");
  repo = await createFixture(join(root, "repo"));
  await repo.write("shared.txt", "one\n");
  baseSha = repo.commit("base");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function sha(value: string) {
  if (!isCommitSha(value)) throw new Error(`not a sha: ${value}`);
  return value;
}

describe("buildDiff (§12.4)", () => {
  it("returns the unified diff of the branch head against the start point", async () => {
    repo.git("switch", "--quiet", "-c", "pi-canopy/x-000001", "main");
    await repo.write("shared.txt", "one\ntwo\n");
    await repo.write("new.txt", "fresh\n");
    const head = repo.commit("work");
    repo.git("switch", "--quiet", "main");

    const diff = await buildDiff({
      repoPath: repo.path,
      branch: "pi-canopy/x-000001",
      startSha: sha(baseSha),
    });

    expect(diff.kind).toBe("ok");
    if (diff.kind !== "ok") return;
    expect(diff.headSha).toBe(head);
    expect(diff.patch).toContain("diff --git a/new.txt b/new.txt");
    expect(diff.patch).toContain("+two");
  });

  it("includes a running build's uncommitted and untracked files from its worktree", async () => {
    const worktree = join(root, "wt");
    repo.git("worktree", "add", "--quiet", "-b", "pi-canopy/x-000002", worktree, "main");
    await writeFile(join(worktree, "shared.txt"), "one\nedited\n");
    await writeFile(join(worktree, "untracked.txt"), "new\n");
    const status = () => repo.git("-C", worktree, "status", "--porcelain");
    const before = status();

    const diff = await buildDiff({
      repoPath: repo.path,
      branch: "pi-canopy/x-000002",
      startSha: sha(baseSha),
      worktree,
    });

    expect(diff.kind).toBe("ok");
    if (diff.kind !== "ok") return;
    expect(diff.patch).toContain("+edited");
    expect(diff.patch).toContain("diff --git a/untracked.txt b/untracked.txt");
    // The build's own index is untouched: nothing got staged.
    expect(status()).toBe(before);
  });

  it("falls back to committed work when the worktree is gone or on another branch", async () => {
    repo.git("switch", "--quiet", "-c", "pi-canopy/x-000003", "main");
    await repo.write("shared.txt", "one\ncommitted\n");
    repo.commit("work");
    repo.git("switch", "--quiet", "main");
    // The repo checkout is on main, not the build branch: its edits are not this build's.
    await repo.write("shared.txt", "one\nsomeone else's\n");

    for (const worktree of [join(root, "gone"), repo.path]) {
      const diff = await buildDiff({
        repoPath: repo.path,
        branch: "pi-canopy/x-000003",
        startSha: sha(baseSha),
        worktree,
      });
      expect(diff.kind).toBe("ok");
      if (diff.kind !== "ok") return;
      expect(diff.patch).toContain("+committed");
      expect(diff.patch).not.toContain("someone else");
    }
  });

  it("gives a null head and an empty patch when the branch does not exist", async () => {
    const diff = await buildDiff({
      repoPath: repo.path,
      branch: "missing",
      startSha: sha(baseSha),
    });
    expect(diff).toEqual({ kind: "ok", headSha: null, patch: "" });
  });
});

describe("isAncestor", () => {
  it("is true for a contained commit and false for a newer one", async () => {
    await repo.write("shared.txt", "one\nmore\n");
    const later = sha(repo.commit("later"));
    expect(
      await isAncestor({ repoPath: repo.path, ancestor: sha(baseSha), descendant: later }),
    ).toBe(true);
    expect(
      await isAncestor({ repoPath: repo.path, ancestor: later, descendant: sha(baseSha) }),
    ).toBe(false);
  });
});

describe("mergeConflicts (thread-structure FR-R4)", () => {
  function branchWith(name: string, from: string, file: string, text: string) {
    repo.git("switch", "--quiet", "-c", name, from);
    return repo.write(file, text).then(() => {
      repo.commit(name);
      repo.git("switch", "--quiet", "main");
    });
  }

  it("is clean when the branches touch different files", async () => {
    await branchWith("ours", "main", "a.txt", "a\n");
    await branchWith("theirs", "main", "b.txt", "b\n");
    expect(await mergeConflicts({ repoPath: repo.path, ours: "ours", theirs: "theirs" })).toEqual({
      kind: "clean",
    });
  });

  it("names each conflicting file once", async () => {
    await branchWith("ours", "main", "shared.txt", "ours\n");
    await branchWith("theirs", "main", "shared.txt", "theirs\n");
    expect(await mergeConflicts({ repoPath: repo.path, ours: "ours", theirs: "theirs" })).toEqual({
      kind: "conflicts",
      paths: ["shared.txt"],
    });
  });

  it("fails on an unknown branch", async () => {
    const result = await mergeConflicts({ repoPath: repo.path, ours: "main", theirs: "nope" });
    expect(result.kind).toBe("failed");
  });
});
