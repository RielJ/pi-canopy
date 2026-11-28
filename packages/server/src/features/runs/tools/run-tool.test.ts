import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RunAllowlist } from "./argv-policy";
import type { CommitSha } from "./git-tree";
import { createDiscussTools } from "./discuss-tools";
import { createScratchWorktrees, type ScratchWorktrees } from "./scratch";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "./testing/temp-repo";
import { openToolHarness, resultText, type ToolHarness } from "./testing/tool-harness";

/** The configured "test" command: records where it ran and which env names it saw. */
const TEST_SCRIPT = `
import { writeFileSync } from "node:fs";
writeFileSync("ran.txt", process.cwd());
console.log(JSON.stringify({ cwd: process.cwd(), env: Object.keys(process.env).sort(), args: process.argv.slice(2) }));
`;

const allowlist: RunAllowlist = {
  commands: [
    { name: "test", argv: ["node", "run-tests.mjs"], extraArgs: "append" },
    { name: "hang", argv: ["node", "-e", "setTimeout(() => {}, 60000)"], extraArgs: "none" },
  ],
};

let dir: string;
let repo: TempRepo;
let commit: CommitSha;
let worktrees: ScratchWorktrees;
let tools: ToolHarness;
let scratchPath: string;
const secretName = "CANOPY_TEST_API_TOKEN";
const ctx = BACKGROUND_CONTEXT;

beforeAll(async () => {
  dir = await tempDir("pi-canopy-run-tool-");
  repo = await createTempRepo(join(dir, "repo"));
  await repo.write("run-tests.mjs", TEST_SCRIPT);
  await repo.write("x", "keep me\n");
  await repo.write("src/a.ts", "export const hello = 1;\n");
  await repo.link("out", "/etc");
  commit = repo.commit("initial");
  await repo.write("src/a.ts", "export const hello = 'uncommitted';\n");

  worktrees = createScratchWorktrees({ dataDir: join(dir, "data") });
  scratchPath = worktrees.pathFor({ rootId: "root-1", threadId: "thread-1" });
  process.env[secretName] = "s3cret";
  tools = await openToolHarness({
    dir,
    tools: createDiscussTools({
      resolveTarget: async () => ({
        repoPath: repo.path,
        commit,
        rootId: "root-1",
        threadId: "thread-1",
        allowlist,
      }),
      worktrees,
      runLimits: { timeoutSeconds: 1, maxBytes: 50 * 1024, maxLines: 2000 },
    }),
  });
});

afterAll(async () => {
  Reflect.deleteProperty(process.env, secretName);
  await tools.close();
  await removeDir(dir);
});

describe("run", () => {
  it("runs the configured test command in the scratch worktree, not the user's checkout", async () => {
    const statusBefore = repo.git("status", "--porcelain");
    const result = await tools.call("run", { argv: ["node", "run-tests.mjs", "src/a.ts"] });
    expect(result.isError).toBe(false);
    const report: unknown = JSON.parse(resultText(result).split("\n")[0] ?? "");
    expect(report).toMatchObject({ cwd: scratchPath, args: ["src/a.ts"] });
    expect(resultText(result)).toContain("[exit code 0]");

    expect(await readFile(join(scratchPath, "ran.txt"), "utf8")).toBe(scratchPath);
    expect(existsSync(join(repo.path, "ran.txt"))).toBe(false);
    expect(repo.git("status", "--porcelain")).toBe(statusBefore);
    // The worktree is detached at the thread's commit, without the checkout's uncommitted edit.
    expect(await readFile(join(scratchPath, "src/a.ts"), "utf8")).toBe("export const hello = 1;\n");
  });

  it("scrubs secrets from the child's environment", async () => {
    const result = await tools.call("run", { argv: ["node", "run-tests.mjs"] });
    const report: unknown = JSON.parse(resultText(result).split("\n")[0] ?? "");
    expect(report).toMatchObject({ env: expect.not.arrayContaining([secretName]) });
    expect(report).toMatchObject({ env: expect.arrayContaining(["PATH", "GIT_CONFIG_NOSYSTEM"]) });
  });

  it("runs git read commands in the worktree", async () => {
    const result = await tools.call("run", { argv: ["git", "log", "--format=%s"] });
    expect(result.isError).toBe(false);
    expect(resultText(result)).toBe("initial\n\n[exit code 0]");
  });

  it.each([
    [["rm", "-rf", "x"], "is not on the allowlist"],
    [["git", "push"], "git push is not allowed"],
    [["git", "-c", "core.sshCommand=touch pwned", "log"], "options before the subcommand"],
    [["git", "log", "--output=pwned.txt"], "--output"],
    [["rg", "--pre", "sh", "x"], "--pre"],
    [["rg", "root", "out"], "resolves outside the worktree"],
    [["sh", "-c", "touch pwned"], "is not on the allowlist"],
  ])("rejects %j without running it", async (argv, message) => {
    const result = await tools.call("run", { argv });
    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain(message);
    expect(existsSync(join(scratchPath, "x"))).toBe(true);
    expect(existsSync(join(scratchPath, "pwned"))).toBe(false);
    expect(existsSync(join(scratchPath, "pwned.txt"))).toBe(false);
  });

  it("passes shell metacharacters literally: rm never runs", async () => {
    const result = await tools.call("run", { argv: ["git", "log", ";", "rm", "-rf", "x"] });
    // git itself rejects the arguments; no shell ever sees ";".
    expect(result.isError).toBe(true);
    expect(resultText(result)).toMatch(/\[exit code (?!0)\d+\]/);
    expect(await readFile(join(scratchPath, "x"), "utf8")).toBe("keep me\n");
  });

  it("stops a command at the timeout", async () => {
    const started = Date.now();
    const result = await tools.call("run", { argv: ["node", "-e", "setTimeout(() => {}, 60000)"] });
    expect(result.isError).toBe(true);
    expect(resultText(result).toLowerCase()).toContain("timed out");
    expect(Date.now() - started).toBeLessThan(10_000);
  });
});

describe("scratch worktrees", () => {
  it("reuses an existing worktree after a restart and removes it on settle", async () => {
    const target = { repoPath: repo.path, rootId: "root-1", threadId: "thread-2", commit };
    const first = await worktrees.ensure(target, ctx);
    expect(first).toEqual({ ok: true, path: worktrees.pathFor(target), created: true });
    const again = await worktrees.ensure(target, ctx);
    expect(again).toMatchObject({ ok: true, created: false });

    // A new manager over the same data dir stands in for a server restart.
    const restarted = createScratchWorktrees({ dataDir: join(dir, "data") });
    expect(await restarted.ensure(target, ctx)).toMatchObject({ ok: true, created: false });

    expect(await restarted.remove(target, ctx)).toMatchObject({ ok: true });
    expect(existsSync(worktrees.pathFor(target))).toBe(false);
    expect(repo.git("worktree", "list", "--porcelain")).not.toContain("thread-2");
  });

  it("creates concurrent first calls once", async () => {
    const target = { repoPath: repo.path, rootId: "root-1", threadId: "thread-3", commit };
    const results = await Promise.all([
      worktrees.ensure(target, ctx),
      worktrees.ensure(target, ctx),
    ]);
    expect(results.map((r) => r.ok)).toEqual([true, true]);
    await worktrees.remove(target, ctx);
  });

  it("rejects ids that would escape the scratch directory", async () => {
    const result = await worktrees.ensure(
      { repoPath: repo.path, rootId: "..", threadId: "t", commit },
      ctx,
    );
    expect(result).toMatchObject({ ok: false });
  });
});
