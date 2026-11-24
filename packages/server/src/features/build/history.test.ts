import { rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isCommitSha } from "@/lib/git/commit-sha";
import { buildDiff, isAncestor } from "./history";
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
