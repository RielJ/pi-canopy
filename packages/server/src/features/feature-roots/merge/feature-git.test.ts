import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createFixture, tempDir, type Fixture } from "@/features/build/testing/git-fixture";
import {
  cleanupFeature,
  defaultGit,
  finishIntegration,
  GIT_TIMED_OUT,
  integrateNode,
  integrationPath,
  mergeIntoBase,
  type Git,
} from "./feature-git";

const FEATURE = "canopy/feat-oauth";

let root: string;
let repo: Fixture;
let integration: string;

beforeEach(async () => {
  root = await tempDir("canopy-feat-");
  repo = await createFixture(join(root, "repo"));
  await repo.write("shared.txt", "one\ntwo\nthree\n");
  repo.commit("base");
  repo.git("branch", FEATURE, "main");
  integration = integrationPath({
    dataDir: join(root, "data"),
    rootId: "1",
    featureBranch: FEATURE,
  });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const tip = (ref: string) => repo.git("rev-parse", ref).trim();
const branches = () =>
  repo
    .git("for-each-ref", "--format=%(refname:short)", "refs/heads")
    .split("\n")
    .filter((line) => line !== "");

/** A node branch cut from the feature branch with one commit writing `file`. */
async function nodeBranch(name: string, file: string, content: string): Promise<string> {
  repo.git("switch", "--quiet", "-c", name, FEATURE);
  await repo.write(file, content);
  const sha = repo.commit(`${name} work`);
  repo.git("switch", "--quiet", "main");
  return sha;
}

/** A git that answers every call with "did not exit", counting calls. */
function hungGit(): { git: Git; calls: string[][] } {
  const calls: string[][] = [];
  return {
    calls,
    git: async (_cwd, args) => {
      calls.push([...args]);
      return { kind: "failed", message: "Command failed: timed out" };
    },
  };
}

describe("integrationPath", () => {
  it("sits next to the node worktrees (OQ1)", () => {
    expect(integrationPath({ dataDir: "/d", rootId: "7", featureBranch: FEATURE })).toBe(
      "/d/worktrees/7/feat-oauth-integration",
    );
  });
});

describe("integrateNode (FR-M2)", () => {
  it("merges a node --no-ff into the feature branch, then reports already_merged", async () => {
    const nodeSha = await nodeBranch("pi-canopy/a-000001", "a.txt", "a\n");
    const input = {
      repoPath: repo.path,
      featureBranch: FEATURE,
      nodeBranch: "pi-canopy/a-000001",
      path: integration,
    };
    const first = await integrateNode(input);
    expect(first).toMatchObject({ kind: "merged" });
    expect(tip(FEATURE)).not.toBe(nodeSha);
    expect(repo.git("rev-list", "--parents", "-n", "1", FEATURE).trim().split(" ")).toHaveLength(3);
    expect(tip("main")).not.toBe(tip(FEATURE));
    expect(await integrateNode(input)).toEqual({ kind: "already_merged" });
  });

  it("leaves a conflict mid-merge, re-reports it, and finishIntegration commits the resolution", async () => {
    await nodeBranch("pi-canopy/a-000001", "shared.txt", "one\nA\nthree\n");
    await nodeBranch("pi-canopy/b-000002", "shared.txt", "one\nB\nthree\n");
    const base = { repoPath: repo.path, featureBranch: FEATURE, path: integration };
    expect(await integrateNode({ ...base, nodeBranch: "pi-canopy/a-000001" })).toMatchObject({
      kind: "merged",
    });
    const featureBefore = tip(FEATURE);

    const conflict = await integrateNode({ ...base, nodeBranch: "pi-canopy/b-000002" });
    expect(conflict).toMatchObject({ kind: "conflict", files: ["shared.txt"] });
    if (conflict.kind !== "conflict") throw new Error("expected conflict");
    expect(await readFile(join(conflict.path, "shared.txt"), "utf8")).toContain("<<<<<<<");
    expect(tip(FEATURE)).toBe(featureBefore);
    // Re-running while the merge is open reports the same conflict, not a new error.
    expect(await integrateNode({ ...base, nodeBranch: "pi-canopy/b-000002" })).toMatchObject({
      kind: "conflict",
      files: ["shared.txt"],
    });

    expect(await finishIntegration({ path: conflict.path })).toMatchObject({ kind: "refused" });
    await writeFile(join(conflict.path, "shared.txt"), "one\nAB\nthree\n");
    repo.git("-C", conflict.path, "add", "shared.txt");
    const done = await finishIntegration({ path: conflict.path });
    expect(done).toMatchObject({ kind: "merged" });
    expect(tip(FEATURE)).not.toBe(featureBefore);
    expect(await integrateNode({ ...base, nodeBranch: "pi-canopy/b-000002" })).toEqual({
      kind: "already_merged",
    });
  });

  it("reads a node that landed at finish (U4a) as merged, with no integration worktree", async () => {
    const sha = await nodeBranch("pi-canopy/a-000001", "a.txt", "a\n");
    repo.git("update-ref", `refs/heads/${FEATURE}`, sha);
    const result = await integrateNode({
      repoPath: repo.path,
      featureBranch: FEATURE,
      nodeBranch: "pi-canopy/a-000001",
      path: integration,
    });
    expect(result).toEqual({ kind: "already_merged" });
    expect(existsSync(integration)).toBe(false);
  });

  it("stops with the timeout message and changes nothing when git does not exit", async () => {
    await nodeBranch("pi-canopy/a-000001", "a.txt", "a\n");
    const hung = hungGit();
    const result = await integrateNode({
      repoPath: repo.path,
      featureBranch: FEATURE,
      nodeBranch: "pi-canopy/a-000001",
      path: integration,
      git: hung.git,
    });
    expect(result).toEqual({ kind: "timeout", message: GIT_TIMED_OUT });
    // U4a: the first question is whether the node already landed.
    expect(hung.calls).toEqual([
      ["merge-base", "--is-ancestor", "refs/heads/pi-canopy/a-000001", `refs/heads/${FEATURE}`],
    ]);
    expect(tip(FEATURE)).toBe(tip("main"));
  });
});

describe("mergeIntoBase (FR-M3)", () => {
  async function integrated(): Promise<void> {
    await nodeBranch("pi-canopy/a-000001", "a.txt", "a\n");
    const result = await integrateNode({
      repoPath: repo.path,
      featureBranch: FEATURE,
      nodeBranch: "pi-canopy/a-000001",
      path: integration,
    });
    expect(result).toMatchObject({ kind: "merged" });
  }
  const temp = () => join(root, "data", "worktrees", "1", "feat-oauth-merge");

  it("merges in the project checkout when base is checked out there and clean", async () => {
    await integrated();
    const input = {
      repoPath: repo.path,
      baseBranch: "main",
      featureBranch: FEATURE,
      tempPath: temp(),
    };
    expect(await mergeIntoBase(input)).toMatchObject({ kind: "merged" });
    expect(existsSync(join(repo.path, "a.txt"))).toBe(true);
    expect(repo.git("merge-base", "--is-ancestor", FEATURE, "main")).toBe("");
    expect(await mergeIntoBase(input)).toEqual({ kind: "already_merged" });
  });

  it("refuses a dirty main checkout and names the files", async () => {
    await integrated();
    await repo.write("shared.txt", "dirty\n");
    await repo.write("new.txt", "untracked\n");
    const before = tip("main");
    const result = await mergeIntoBase({
      repoPath: repo.path,
      baseBranch: "main",
      featureBranch: FEATURE,
      tempPath: temp(),
    });
    expect(result).toMatchObject({ kind: "refused" });
    if (result.kind !== "refused") throw new Error("expected refused");
    // F55: the files come as data; the message says what is wrong without listing them again.
    expect(result.message).toBe("Main checkout has uncommitted changes.");
    expect(result.files?.toSorted()).toEqual(["new.txt", "shared.txt"]);
    expect(tip("main")).toBe(before);
  });

  it("refuses when base is checked out in another worktree and names it", async () => {
    await integrated();
    repo.git("switch", "--quiet", "--detach", "main");
    const other = join(root, "other");
    repo.git("worktree", "add", "--quiet", other, "main");
    const result = await mergeIntoBase({
      repoPath: repo.path,
      baseBranch: "main",
      featureBranch: FEATURE,
      tempPath: temp(),
    });
    expect(result).toMatchObject({ kind: "refused" });
    if (result.kind !== "refused") throw new Error("expected refused");
    expect(result.message).toContain("checked out in another worktree");
    expect(result.message).toContain("other");
  });

  it("uses a temporary worktree when base is checked out nowhere, and removes it", async () => {
    await integrated();
    repo.git("switch", "--quiet", "--detach", "main");
    const result = await mergeIntoBase({
      repoPath: repo.path,
      baseBranch: "main",
      featureBranch: FEATURE,
      tempPath: temp(),
    });
    expect(result).toMatchObject({ kind: "merged" });
    expect(repo.git("merge-base", "--is-ancestor", FEATURE, "main")).toBe("");
    expect(existsSync(temp())).toBe(false);
    expect(repo.git("worktree", "list")).not.toContain("feat-oauth-merge");
  });

  it("aborts a conflict and leaves base where it was", async () => {
    await integrated();
    await nodeBranch("pi-canopy/b-000002", "shared.txt", "one\nB\nthree\n");
    expect(
      await integrateNode({
        repoPath: repo.path,
        featureBranch: FEATURE,
        nodeBranch: "pi-canopy/b-000002",
        path: integration,
      }),
    ).toMatchObject({ kind: "merged" });
    await repo.write("shared.txt", "one\nMAIN\nthree\n");
    const before = repo.commit("main moved");
    const result = await mergeIntoBase({
      repoPath: repo.path,
      baseBranch: "main",
      featureBranch: FEATURE,
      tempPath: temp(),
    });
    expect(result).toEqual({ kind: "conflict", files: ["shared.txt"] });
    expect(tip("main")).toBe(before);
    expect(repo.git("status", "--porcelain")).toBe("");
  });

  it("stops with the timeout message and changes nothing when git does not exit", async () => {
    await integrated();
    const before = tip("main");
    const result = await mergeIntoBase({
      repoPath: repo.path,
      baseBranch: "main",
      featureBranch: FEATURE,
      tempPath: temp(),
      git: hungGit().git,
    });
    expect(result).toEqual({ kind: "timeout", message: GIT_TIMED_OUT });
    expect(tip("main")).toBe(before);
  });
});

describe("cleanupFeature (FR-M4, FR-M5)", () => {
  const temp = () => join(root, "data", "worktrees", "1", "feat-oauth-cleanup");

  async function mergedFeature(): Promise<string> {
    await nodeBranch("pi-canopy/a-000001", "a.txt", "a\n");
    const node = join(root, "data", "worktrees", "1", "node-a");
    repo.git("worktree", "add", "--quiet", node, "pi-canopy/a-000001");
    await integrateNode({
      repoPath: repo.path,
      featureBranch: FEATURE,
      nodeBranch: "pi-canopy/a-000001",
      path: integration,
    });
    const merged = await mergeIntoBase({
      repoPath: repo.path,
      baseBranch: "main",
      featureBranch: FEATURE,
      tempPath: temp(),
    });
    expect(merged).toMatchObject({ kind: "merged" });
    return node;
  }

  it("removes the worktrees, deletes merged branches with -d, keeps unmerged ones, then is a no-op", async () => {
    const node = await mergedFeature();
    await nodeBranch("pi-canopy/stray-000003", "stray.txt", "s\n");
    const input = {
      repoPath: repo.path,
      baseBranch: "main",
      worktreePaths: [node, integration],
      branches: [
        FEATURE,
        "pi-canopy/a-000001",
        "pi-canopy/stray-000003",
        "main",
        "pi-canopy/gone-000009",
      ],
      tempPath: temp(),
    };
    const first = await cleanupFeature(input);
    expect(first).toMatchObject({
      deletedBranches: [FEATURE, "pi-canopy/a-000001"],
      unmergedBranches: ["pi-canopy/stray-000003"],
    });
    if (!("removedWorktrees" in first)) throw new Error("expected a cleanup result");
    expect(first.removedWorktrees).toHaveLength(2);
    expect(existsSync(node)).toBe(false);
    expect(existsSync(integration)).toBe(false);
    expect(branches().sort()).toEqual(["main", "pi-canopy/stray-000003"]);

    expect(await cleanupFeature(input)).toEqual({
      removedWorktrees: [],
      deletedBranches: [],
      unmergedBranches: ["pi-canopy/stray-000003"],
    });
  });

  it("deletes branches through a temporary detached worktree when base is checked out nowhere", async () => {
    const node = await mergedFeature();
    repo.git("switch", "--quiet", "--detach", "main");
    const result = await cleanupFeature({
      repoPath: repo.path,
      baseBranch: "main",
      worktreePaths: [node, integration],
      branches: [FEATURE, "pi-canopy/a-000001"],
      tempPath: temp(),
    });
    expect(result).toMatchObject({
      deletedBranches: [FEATURE, "pi-canopy/a-000001"],
      unmergedBranches: [],
    });
    expect(existsSync(temp())).toBe(false);
    expect(branches()).toEqual(["main"]);
  });

  it("stops with the timeout message and removes nothing when git does not exit", async () => {
    const node = await mergedFeature();
    const hung = hungGit();
    const result = await cleanupFeature({
      repoPath: repo.path,
      baseBranch: "main",
      worktreePaths: [node, integration],
      branches: [FEATURE, "pi-canopy/a-000001"],
      tempPath: temp(),
      git: hung.git,
    });
    expect(result).toEqual({ kind: "timeout", message: GIT_TIMED_OUT });
    expect(hung.calls).toEqual([["worktree", "list", "--porcelain", "-z"]]);
    expect(existsSync(node)).toBe(true);
    expect(branches()).toContain(FEATURE);
  });

  it("a timeout partway through reading leaves every worktree and branch in place", async () => {
    const node = await mergedFeature();
    const real = defaultGit();
    let calls = 0;
    const flaky: Git = async (cwd, args, env) => {
      calls += 1;
      if (args[0] === "merge-base") return { kind: "failed", message: "timed out" };
      return real(cwd, args, env);
    };
    const result = await cleanupFeature({
      repoPath: repo.path,
      baseBranch: "main",
      worktreePaths: [node, integration],
      branches: [FEATURE, "pi-canopy/a-000001"],
      tempPath: temp(),
      git: flaky,
    });
    expect(result).toEqual({ kind: "timeout", message: GIT_TIMED_OUT });
    expect(calls).toBeGreaterThan(1);
    expect(existsSync(node)).toBe(true);
    expect(existsSync(integration)).toBe(true);
    expect(branches()).toContain(FEATURE);
  });
});

/** A `Git` that really spawns `file`, mapped the way `runGit` maps execFile's callback. */
function spawnGit(file: string): Git {
  return (cwd, args) =>
    new Promise((done) => {
      execFile(file, [...args], { cwd }, (error, stdout, stderr) => {
        if (error === null) done({ kind: "ok", stdout });
        else if (typeof error.code === "number")
          done({ kind: "exit", exitCode: error.code, stderr: stderr.trim(), stdout });
        else done({ kind: "failed", message: error.message });
      });
    });
}

describe("a git that never starts (F12)", () => {
  it("reports a missing cwd as spawn ENOENT, not as a timeout", async () => {
    await nodeBranch("pi-canopy/a-000001", "a.txt", "a\n");
    const result = await integrateNode({
      repoPath: join(root, "missing"),
      featureBranch: FEATURE,
      nodeBranch: "pi-canopy/a-000001",
      path: integration,
    });
    expect(result).toEqual({
      kind: "failed",
      message: expect.stringMatching(/^git merge-base .* failed: spawn git ENOENT$/),
    });
    expect(tip(FEATURE)).toBe(tip("main"));
  });

  it("reports a git binary that does not exist as spawn ENOENT", async () => {
    const result = await finishIntegration({
      path: repo.path,
      git: spawnGit(join(root, "no-such-git")),
    });
    expect(result).toMatchObject({ kind: "failed", message: expect.stringContaining("ENOENT") });
  });

  it("reports a git binary that cannot run as spawn EACCES and leaves base alone", async () => {
    const notExecutable = join(root, "git-no-exec");
    await writeFile(notExecutable, "#!/bin/sh\n", { mode: 0o644 });
    const before = tip("main");
    const result = await mergeIntoBase({
      repoPath: repo.path,
      baseBranch: "main",
      featureBranch: FEATURE,
      tempPath: join(root, "data", "tmp-merge"),
      git: spawnGit(notExecutable),
    });
    expect(result).toEqual({
      kind: "failed",
      message: expect.stringMatching(/failed: spawn .*git-no-exec EACCES$/),
    });
    expect(result).not.toHaveProperty("message", GIT_TIMED_OUT);
    expect(tip("main")).toBe(before);
  });

  it("keeps the timeout message for a git killed by the timeout", async () => {
    const killed: Git = (cwd) =>
      new Promise((done) => {
        execFile("sleep", ["5"], { cwd, timeout: 50, killSignal: "SIGKILL" }, (error) =>
          done({ kind: "failed", message: error?.message ?? "no error" }),
        );
      });
    expect(await finishIntegration({ path: repo.path, git: killed })).toEqual({
      kind: "timeout",
      message: GIT_TIMED_OUT,
    });
  });
});
