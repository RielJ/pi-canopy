import { existsSync } from "node:fs";
import { chmod, cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createFixture, tempDir, type Fixture } from "./testing/git-fixture";
import { buildLocation } from "./naming";
import { ensureWorktree, recordBuildResult, removeWorktree, worktreeBase } from "./worktrees";

// Every test spawns real git processes: about 15 for one `ensureWorktree`, 150 for the whole
// lifecycle test. That is 2 s alone and more than the 5 s default when several agents run tests
// at once (F37), so this file gets 30 s. The global timeout stays at the default.
vi.setConfig({ testTimeout: 30_000 });

let template: string;
let templateSha: string;
let root: string;
let repo: Fixture;
let baseSha: string;

// One `git init` and base commit for the file; each test copies it, which skips seven git
// processes per test.
beforeAll(async () => {
  template = await tempDir("canopy-wt-template-");
  const fixture = await createFixture(template);
  await fixture.write("shared.txt", "one\ntwo\nthree\n");
  templateSha = fixture.commit("base");
});

afterAll(async () => {
  await rm(template, { recursive: true, force: true });
});

beforeEach(async () => {
  root = await tempDir("canopy-wt-");
  await cp(template, join(root, "repo"), { recursive: true });
  repo = await createFixture(join(root, "repo"), { existing: true });
  baseSha = templateSha;
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function location(threadId: string, title: string) {
  const result = buildLocation({ dataDir: join(root, "data"), rootId: "1", threadId, title });
  if (result.kind !== "ok") throw new Error(result.message);
  return result;
}

/** A `pi-canopy/*` dependency branch off `main` with one commit writing `file`. */
async function dependencyBranch(name: string, file: string, content: string): Promise<string> {
  repo.git("switch", "--quiet", "-c", name, "main");
  await repo.write(file, content);
  const sha = repo.commit(`${name} work`);
  repo.git("switch", "--quiet", "main");
  return sha;
}

const tip = (ref: string) => repo.git("rev-parse", ref).trim();

describe("ensureWorktree", () => {
  it("creates the branch at the base tip with no dependencies, then is a no-op", async () => {
    const { path, branch } = location("12", "Add OAuth");
    const first = await ensureWorktree({
      repoPath: repo.path,
      path,
      branch,
      base: "main",
      dependencies: [],
    });
    expect(first).toEqual({
      kind: "ready",
      path,
      branch: "pi-canopy/add-oauth-000012",
      startSha: baseSha,
      created: true,
    });
    expect(tip(branch)).toBe(baseSha);
    expect(await readFile(join(path, "shared.txt"), "utf8")).toBe("one\ntwo\nthree\n");

    const again = await ensureWorktree({
      repoPath: repo.path,
      path,
      branch,
      base: "main",
      dependencies: [],
    });
    expect(again).toEqual({ ...first, created: false });
  });

  it("starts from the dependency's branch tip with one dependency", async () => {
    const depSha = await dependencyBranch("pi-canopy/dep-000001", "dep.txt", "dep\n");
    const { path, branch } = location("2", "After dep");
    const result = await ensureWorktree({
      repoPath: repo.path,
      path,
      branch,
      base: "main",
      dependencies: ["pi-canopy/dep-000001"],
    });
    expect(result).toMatchObject({ kind: "ready", startSha: depSha });
    expect(existsSync(join(path, "dep.txt"))).toBe(true);
    expect(tip("main")).toBe(baseSha);
  });

  it("starts a feature node from the feature branch, cut from main when missing (FR-M1)", async () => {
    expect(worktreeBase({ baseBranch: "main" })).toEqual({ base: "main" });
    const base = worktreeBase({ baseBranch: "main", featureBranch: "canopy/feat-oauth" });
    expect(base).toEqual({ base: "canopy/feat-oauth", baseFrom: "main" });

    const first = location("3", "First node");
    const made = await ensureWorktree({ repoPath: repo.path, ...first, ...base, dependencies: [] });
    expect(made).toMatchObject({ kind: "ready", startSha: baseSha });
    expect(tip("canopy/feat-oauth")).toBe(baseSha);

    // The feature branch moved on (an integrated node): the next node starts from its tip.
    repo.git("switch", "--quiet", "canopy/feat-oauth");
    await repo.write("feature.txt", "integrated\n");
    const featureSha = repo.commit("integrated node");
    repo.git("switch", "--quiet", "main");
    const second = location("4", "Second node");
    const next = await ensureWorktree({
      repoPath: repo.path,
      ...second,
      ...base,
      dependencies: [],
    });
    expect(next).toMatchObject({ kind: "ready", startSha: featureSha });
    expect(existsSync(join(second.path, "feature.txt"))).toBe(true);
    expect(tip("canopy/feat-oauth")).toBe(featureSha);
    expect(tip("main")).toBe(baseSha);
  });

  it("merges several dependencies into the build branch only", async () => {
    const aSha = await dependencyBranch("pi-canopy/a-000001", "a.txt", "a\n");
    const bSha = await dependencyBranch("pi-canopy/b-000002", "b.txt", "b\n");
    const { path, branch } = location("3", "Fan in");
    const result = await ensureWorktree({
      repoPath: repo.path,
      path,
      branch,
      base: "main",
      dependencies: ["pi-canopy/a-000001", "pi-canopy/b-000002"],
    });
    if (result.kind !== "ready") throw new Error(JSON.stringify(result));
    expect(tip(branch)).toBe(result.startSha);
    expect(existsSync(join(path, "a.txt")) && existsSync(join(path, "b.txt"))).toBe(true);
    repo.git("merge-base", "--is-ancestor", aSha, result.startSha);
    repo.git("merge-base", "--is-ancestor", bSha, result.startSha);
    expect(repo.git("log", "-1", "--format=%an <%ae>", result.startSha).trim()).toBe(
      "pi-canopy <pi-canopy@localhost>",
    );
    // Base and dependency branches are untouched.
    expect([tip("main"), tip("pi-canopy/a-000001"), tip("pi-canopy/b-000002")]).toEqual([
      baseSha,
      aSha,
      bSha,
    ]);
  });

  it("reports a conflict and leaves the worktree clean at the base tip", async () => {
    await dependencyBranch("pi-canopy/a-000001", "shared.txt", "one\nA\nthree\n");
    const bSha = await dependencyBranch("pi-canopy/b-000002", "shared.txt", "one\nB\nthree\n");
    const { path, branch } = location("4", "Clash");
    const result = await ensureWorktree({
      repoPath: repo.path,
      path,
      branch,
      base: "main",
      dependencies: ["pi-canopy/a-000001", "pi-canopy/b-000002"],
    });
    expect(result).toEqual({
      kind: "conflict",
      path,
      branch,
      baseSha,
      dependency: "pi-canopy/b-000002",
      mergedBefore: ["pi-canopy/a-000001"],
      files: ["shared.txt"],
    });
    expect(tip(branch)).toBe(baseSha);
    expect(tip("pi-canopy/b-000002")).toBe(bSha);
    const status = repo.git("-C", path, "status", "--porcelain");
    expect(status).toBe("");
    expect(existsSync(join(path, ".git"))).toBe(true);
  });

  it("finishes after a crash between creating the branch and adding the worktree", async () => {
    const { path, branch } = location("5", "Crash one");
    repo.git("branch", branch, "main");
    // A leftover directory with no registration, as a crash during `worktree add` can leave.
    await mkdir(path, { recursive: true });
    await writeFile(join(path, "junk"), "x");
    const result = await ensureWorktree({
      repoPath: repo.path,
      path,
      branch,
      base: "main",
      dependencies: [],
    });
    expect(result).toMatchObject({ kind: "ready", startSha: baseSha, created: true });
    expect(existsSync(join(path, "junk"))).toBe(false);
  });

  it("re-adds the worktree when its directory was deleted by hand", async () => {
    const { path, branch } = location("6", "Gone");
    await ensureWorktree({ repoPath: repo.path, path, branch, base: "main", dependencies: [] });
    await rm(path, { recursive: true, force: true });
    const result = await ensureWorktree({
      repoPath: repo.path,
      path,
      branch,
      base: "main",
      dependencies: [],
    });
    expect(result).toMatchObject({ kind: "ready", startSha: baseSha, created: true });
  });

  it("resumes a merge interrupted by a crash", async () => {
    await dependencyBranch("pi-canopy/a-000001", "a.txt", "a\n");
    await dependencyBranch("pi-canopy/b-000002", "b.txt", "b\n");
    const deps = ["pi-canopy/a-000001", "pi-canopy/b-000002"];
    const { path, branch } = location("7", "Resume");
    const first = await ensureWorktree({
      repoPath: repo.path,
      path,
      branch,
      base: "main",
      dependencies: deps,
    });
    if (first.kind !== "ready") throw new Error(JSON.stringify(first));
    // Simulate a crash after the first merge, mid second merge: drop the start marker, rewind the
    // branch to after merge one, and leave a half-done merge in the index.
    const gitDir = repo.git("-C", path, "rev-parse", "--absolute-git-dir").trim();
    await rm(join(gitDir, "pi-canopy-start"));
    repo.git("-C", path, "reset", "--hard", "--quiet", `${first.startSha}^1`);
    repo.git("-C", path, "merge", "--no-commit", "--no-ff", "pi-canopy/b-000002");
    const again = await ensureWorktree({
      repoPath: repo.path,
      path,
      branch,
      base: "main",
      dependencies: deps,
    });
    if (again.kind !== "ready") throw new Error(JSON.stringify(again));
    expect(again.created).toBe(false);
    expect(existsSync(join(path, "a.txt")) && existsSync(join(path, "b.txt"))).toBe(true);
    expect(repo.git("-C", path, "status", "--porcelain")).toBe("");
  });

  it("never moves an existing build branch", async () => {
    const { path, branch } = location("8", "Keep");
    await repo.write("later.txt", "x");
    const laterSha = repo.commit("later");
    repo.git("branch", branch, laterSha);
    repo.git("reset", "--hard", "--quiet", baseSha);
    const result = await ensureWorktree({
      repoPath: repo.path,
      path,
      branch,
      base: "main",
      dependencies: [],
    });
    expect(result).toMatchObject({ kind: "ready", startSha: laterSha });
  });

  it("rejects a branch outside pi-canopy/ and a missing base", async () => {
    const { path } = location("9", "Bad");
    expect(
      await ensureWorktree({
        repoPath: repo.path,
        path,
        branch: "main",
        base: "main",
        dependencies: [],
      }),
    ).toMatchObject({ kind: "failed" });
    expect(
      await ensureWorktree({
        repoPath: repo.path,
        path,
        branch: "pi-canopy/x",
        base: "nope",
        dependencies: [],
      }),
    ).toMatchObject({ kind: "failed", message: expect.stringContaining("nope") });
  });
});

describe("recordBuildResult", () => {
  it("returns the head and the commits since the start point", async () => {
    const { path, branch } = location("10", "Record");
    const ready = await ensureWorktree({
      repoPath: repo.path,
      path,
      branch,
      base: "main",
      dependencies: [],
    });
    if (ready.kind !== "ready") throw new Error(JSON.stringify(ready));
    const wt = await createFixture(path, { existing: true });
    await wt.write("x.txt", "1");
    const c1 = wt.commit("first change");
    await wt.write("x.txt", "2");
    const c2 = wt.commit("second change");
    expect(
      await recordBuildResult({ repoPath: repo.path, branch, startSha: ready.startSha }),
    ).toEqual({
      kind: "ok",
      headSha: c2,
      commits: [
        { sha: c1, subject: "first change" },
        { sha: c2, subject: "second change" },
      ],
    });
  });

  it("returns no commits when the run made none", async () => {
    const { path, branch } = location("11", "Idle");
    const ready = await ensureWorktree({
      repoPath: repo.path,
      path,
      branch,
      base: "main",
      dependencies: [],
    });
    if (ready.kind !== "ready") throw new Error(JSON.stringify(ready));
    expect(
      await recordBuildResult({ repoPath: repo.path, branch, startSha: ready.startSha }),
    ).toEqual({ kind: "ok", headSha: baseSha, commits: [] });
  });
});

describe("removeWorktree", () => {
  it("removes a dirty worktree and keeps the branch", async () => {
    const { path, branch } = location("13", "Remove");
    await ensureWorktree({ repoPath: repo.path, path, branch, base: "main", dependencies: [] });
    await writeFile(join(path, "dirty.txt"), "uncommitted");
    expect(await removeWorktree({ repoPath: repo.path, path })).toEqual({
      kind: "ok",
      removed: true,
    });
    expect(existsSync(path)).toBe(false);
    expect(tip(branch)).toBe(baseSha);
    expect(repo.git("worktree", "list", "--porcelain")).not.toContain(path);
  });

  it("with keepIfDirty, keeps a worktree that has uncommitted or untracked files", async () => {
    const { path, branch } = location("14", "Keep dirty");
    await ensureWorktree({ repoPath: repo.path, path, branch, base: "main", dependencies: [] });
    await writeFile(join(path, "wip.txt"), "not committed");
    expect(await removeWorktree({ repoPath: repo.path, path, keepIfDirty: true })).toEqual({
      kind: "ok",
      removed: false,
      dirty: true,
    });
    expect(existsSync(join(path, "wip.txt"))).toBe(true);
  });

  it("with keepIfDirty, removes a worktree whose only extra files are git-ignored", async () => {
    const { path, branch } = location("15", "Ignored only");
    await ensureWorktree({ repoPath: repo.path, path, branch, base: "main", dependencies: [] });
    // info/exclude lives in the common git dir, so it applies to every worktree.
    await writeFile(join(repo.path, ".git", "info", "exclude"), "node_modules/\n");
    await mkdir(join(path, "node_modules"), { recursive: true });
    await writeFile(join(path, "node_modules", "dep.js"), "x");
    expect(await removeWorktree({ repoPath: repo.path, path, keepIfDirty: true })).toEqual({
      kind: "ok",
      removed: true,
    });
    expect(existsSync(path)).toBe(false);
    expect(tip(branch)).toBe(baseSha);
  });

  it("leaves a directory alone when it is not a registered worktree", async () => {
    const stray = join(root, "data", "worktrees", "1", "stray-000001");
    await mkdir(stray, { recursive: true });
    await writeFile(join(stray, "keep.txt"), "mine");
    expect(await removeWorktree({ repoPath: repo.path, path: stray })).toEqual({
      kind: "ok",
      removed: false,
    });
    expect(existsSync(join(stray, "keep.txt"))).toBe(true);
  });
});

describe("hooks in the repository", () => {
  it("do not run during worktree add or dependency merges", async () => {
    await dependencyBranch("pi-canopy/a-000001", "a.txt", "a\n");
    await dependencyBranch("pi-canopy/b-000002", "b.txt", "b\n");
    // Install the hooks after the fixture's own git calls: macOS checks a new executable on its
    // first run, which cost about 1 s per test when the fixture's `switch` ran them.
    const marker = join(root, "hook-ran");
    for (const hook of [
      "post-checkout",
      "pre-merge-commit",
      "post-merge",
      "reference-transaction",
    ]) {
      await repo.write(`.git/hooks/${hook}`, `#!/bin/sh\necho ${hook} >> "${marker}"\n`);
      await chmod(join(repo.path, ".git/hooks", hook), 0o755);
    }
    const { path, branch } = location("14", "Hooks");
    const result = await ensureWorktree({
      repoPath: repo.path,
      path,
      branch,
      base: "main",
      dependencies: ["pi-canopy/a-000001", "pi-canopy/b-000002"],
    });
    expect(result.kind).toBe("ready");
    expect(existsSync(marker)).toBe(false);
  });
});

describe("whole lifecycle", () => {
  it("never pushes, never moves main or a dependency branch, never deletes a pi-canopy branch", async () => {
    const remote = await createFixture(join(root, "remote.git"), { bare: true });
    repo.git("remote", "add", "origin", remote.path);
    repo.git("push", "--quiet", "origin", "main");
    await dependencyBranch("pi-canopy/a-000001", "a.txt", "a\n");
    await dependencyBranch("pi-canopy/b-000002", "b.txt", "b\n");
    await dependencyBranch("pi-canopy/c-000003", "shared.txt", "one\nC\nthree\n");
    await dependencyBranch("pi-canopy/d-000004", "shared.txt", "one\nD\nthree\n");
    const refs = () => repo.git("for-each-ref", "--format=%(refname) %(objectname)", "refs/heads");
    const remoteRefs = () => remote.git("for-each-ref", "--format=%(refname) %(objectname)");
    const before = refs();
    const remoteBefore = remoteRefs();

    const built: string[] = [];
    const cases = [
      { id: "20", deps: [] },
      { id: "21", deps: ["pi-canopy/a-000001"] },
      { id: "22", deps: ["pi-canopy/a-000001", "pi-canopy/b-000002"] },
      { id: "23", deps: ["pi-canopy/c-000003", "pi-canopy/d-000004"] },
    ];
    for (const { id, deps } of cases) {
      const { path, branch } = location(id, `Case ${id}`);
      const input = { repoPath: repo.path, path, branch, base: "main", dependencies: deps };
      const first = await ensureWorktree(input);
      await ensureWorktree(input);
      if (first.kind === "ready")
        await recordBuildResult({ repoPath: repo.path, branch, startSha: first.startSha });
      expect(await removeWorktree({ repoPath: repo.path, path })).toMatchObject({ kind: "ok" });
      expect(await removeWorktree({ repoPath: repo.path, path })).toEqual({
        kind: "ok",
        removed: false,
      });
      built.push(branch);
    }

    const after = refs();
    // Every ref that existed is unchanged, and every build branch still exists.
    for (const line of before.trim().split("\n")) expect(after).toContain(line);
    for (const branch of built) expect(after).toContain(`refs/heads/${branch} `);
    expect(remoteRefs()).toBe(remoteBefore);
    expect(repo.git("for-each-ref", "refs/remotes")).toBe(
      `${tip("origin/main")} commit\trefs/remotes/origin/main\n`,
    );
  });
});

describe("paths with spaces", () => {
  it("works when the repository and the data dir contain spaces", async () => {
    const spaced = await createFixture(join(root, "my repo"));
    await spaced.write("f.txt", "x");
    const sha = spaced.commit("base");
    const located = buildLocation({
      dataDir: join(root, "data dir"),
      rootId: "1",
      threadId: "30",
      title: "Spaced out",
    });
    if (located.kind !== "ok") throw new Error(located.message);
    const ready = await ensureWorktree({
      repoPath: spaced.path,
      path: located.path,
      branch: located.branch,
      base: "main",
      dependencies: [],
    });
    expect(ready).toMatchObject({ kind: "ready", startSha: sha, path: located.path });
    expect(existsSync(join(located.path, "f.txt"))).toBe(true);
    expect(await removeWorktree({ repoPath: spaced.path, path: located.path })).toEqual({
      kind: "ok",
      removed: true,
    });
    expect(existsSync(located.path)).toBe(false);
  });
});
