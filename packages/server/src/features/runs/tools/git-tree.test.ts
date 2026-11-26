import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type CommitSha, resolveBranchHead, resolveCommit } from "./git-tree";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "./testing/temp-repo";

const ctx = BACKGROUND_CONTEXT;
let dir: string;
let repo: TempRepo;
let commit: CommitSha;

beforeAll(async () => {
  dir = await tempDir("pi-canopy-git-tree-");
  repo = await createTempRepo(join(dir, "repo"));
  await repo.write("README.md", "hi\n");
  commit = repo.commit("initial");
});

afterAll(async () => {
  await removeDir(dir);
});

describe("resolveCommit", () => {
  it("expands a short sha to the full commit id", async () => {
    const short = repo.git("rev-parse", "--short", "HEAD").trim();
    expect(short.length).toBeLessThan(commit.length);
    expect(await resolveCommit(repo.path, short, ctx)).toBe(commit);
    expect(await resolveCommit(repo.path, commit, ctx)).toBe(commit);
  });

  it("returns undefined for ref names, options and unknown ids", async () => {
    for (const input of ["main", "HEAD", "--all", "-h", "", "abc", "ffffffff"]) {
      expect({ input, sha: await resolveCommit(repo.path, input, ctx) }).toEqual({
        input,
        sha: undefined,
      });
    }
  });

  it("returns undefined for a tree id", async () => {
    const tree = repo.git("rev-parse", "HEAD^{tree}").trim();
    expect(await resolveCommit(repo.path, tree, ctx)).toBeUndefined();
  });
});

describe("resolveBranchHead", () => {
  it("resolves a pi-canopy build branch to its head commit", async () => {
    repo.git("branch", "pi-canopy/add-login-001", "HEAD");
    expect(await resolveBranchHead(repo.path, "pi-canopy/add-login-001", ctx)).toBe(commit);
  });

  it("returns undefined for revision syntax, options, tags and missing branches", async () => {
    repo.git("tag", "v1", "HEAD");
    const inputs = ["HEAD~0", "main^", "main..main", "main@{0}", ":README.md", "-h", "--all", ""];
    for (const input of [...inputs, "v1", commit, "pi-canopy/missing"]) {
      expect({ input, sha: await resolveBranchHead(repo.path, input, ctx) }).toEqual({
        input,
        sha: undefined,
      });
    }
  });
});
