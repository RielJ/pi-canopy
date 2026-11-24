/**
 * Task #17(a): the repository's own `.git/config`, hooks and attributes must not make a read-only
 * git command run a program. Each trap below writes a marker file when git runs it. A control run
 * with plain git proves each trap is live; the same commands through the discuss tools must leave
 * no marker.
 */
import { execFileSync } from "node:child_process";
import { chmod, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createScratchWorktrees } from "./scratch";
import type { CommitSha } from "./git-tree";
import { createDiscussTools } from "./discuss-tools";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "./testing/temp-repo";
import { openToolHarness, resultText, type ToolHarness } from "./testing/tool-harness";

let dir: string;
let markers: string;
let repo: TempRepo;
let commit: CommitSha;
let tools: ToolHarness;
let scratchPath: string;

/** A script that records `name` in the markers dir and prints nothing. */
async function trap(name: string): Promise<string> {
  const path = join(dir, `trap-${name}.sh`);
  await writeFile(path, `#!/bin/sh\ntouch '${join(markers, name)}'\nexit 0\n`);
  await chmod(path, 0o755);
  return path;
}

async function sprung(): Promise<string[]> {
  return (await readdir(markers)).sort();
}

/** Plain git, as a user's shell would run it: only the system and global config are dropped. */
function plainGit(cwd: string, ...args: string[]): void {
  execFileSync("git", args, {
    cwd,
    env: {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_PAGER: "cat",
    },
    stdio: "ignore",
  });
}

beforeAll(async () => {
  dir = await tempDir("pi-canopy-git-safety-");
  markers = join(dir, "markers");
  await mkdir(markers);
  repo = await createTempRepo(join(dir, "repo"));
  await repo.write("a.txt", "one\n");
  repo.commit("first");
  await repo.write("a.txt", "one\ntwo\n");
  await repo.write(".gitattributes", "*.txt diff=evil\n");
  commit = repo.commit("second");

  repo.git("config", "core.fsmonitor", await trap("fsmonitor"));
  repo.git("config", "diff.external", await trap("external-diff"));
  repo.git("config", "diff.evil.textconv", await trap("textconv"));
  repo.git("config", "core.pager", await trap("pager"));
  const hook = join(repo.path, ".git", "hooks", "post-checkout");
  await writeFile(hook, `#!/bin/sh\ntouch '${join(markers, "post-checkout")}'\n`);
  await chmod(hook, 0o755);

  const worktrees = createScratchWorktrees({ dataDir: join(dir, "data") });
  scratchPath = worktrees.pathFor({ rootId: "root-1", threadId: "thread-1" });
  tools = await openToolHarness({
    dir,
    tools: createDiscussTools({
      resolveTarget: async () => ({
        repoPath: repo.path,
        commit,
        rootId: "root-1",
        threadId: "thread-1",
        allowlist: { commands: [] },
      }),
      worktrees,
    }),
  });
});

afterAll(async () => {
  await tools.close();
  await removeDir(dir);
});

beforeEach(async () => {
  await rm(markers, { recursive: true, force: true });
  await mkdir(markers);
});

describe("git safety overrides", () => {
  it("control: plain git in the user's checkout springs every trap", async () => {
    plainGit(repo.path, "status");
    plainGit(repo.path, "diff", "HEAD~1");
    plainGit(repo.path, "log", "-p", "--no-ext-diff", "-1");
    expect(await sprung()).toEqual(["external-diff", "fsmonitor", "textconv"]);
  });

  it("creates the scratch worktree without running hooks", async () => {
    const result = await tools.call("run", { argv: ["git", "rev-parse", "HEAD"] });
    expect(resultText(result)).toContain(commit);
    expect(await sprung()).toEqual([]);
  });

  it("control: plain git in the scratch worktree springs the fsmonitor trap", async () => {
    await tools.call("run", { argv: ["git", "rev-parse", "HEAD"] });
    plainGit(scratchPath, "status");
    expect(await sprung()).toContain("fsmonitor");
  });

  it.each([
    [["git", "status"]],
    [["git", "diff", "HEAD~1"]],
    [["git", "log", "-p", "-2"]],
    [["git", "show", "HEAD"]],
    [["git", "blame", "a.txt"]],
    [["git", "ls-files"]],
    [["git", "grep", "two"]],
  ])("run %j springs no trap", async (argv) => {
    const result = await tools.call("run", { argv });
    expect(resultText(result)).toContain("[exit code 0]");
    expect(await sprung()).toEqual([]);
  });

  it("the read tools spring no trap", async () => {
    await tools.call("read", { path: "a.txt" });
    await tools.call("ls", {});
    await tools.call("grep", { pattern: "two" });
    expect(await sprung()).toEqual([]);
  });

  it("rejects --ext-diff and --textconv from the model", async () => {
    for (const argv of [
      ["git", "diff", "--ext-diff", "HEAD~1"],
      ["git", "log", "-p", "--textconv"],
    ]) {
      const result = await tools.call("run", { argv });
      expect(result.isError).toBe(true);
      expect(resultText(result)).toContain("is not allowed");
    }
    expect(await sprung()).toEqual([]);
  });
});
