import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CheckJob, CheckQueue } from "@/features/checks/check-queue";
import type { RunAllowlist } from "./argv-policy";
import { createDiscussTools } from "./discuss-tools";
import type { CommitSha } from "./git-tree";
import { createScratchWorktrees } from "./scratch";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "./testing/temp-repo";
import { openToolHarness, resultText, type ToolHarness } from "./testing/tool-harness";

const allowlist: RunAllowlist = {
  commands: [
    { name: "test", argv: ["vitest", "run"], extraArgs: "append" },
    { name: "echo", argv: ["node", "-e", "console.log('quick')"], extraArgs: "none" },
    { name: "pnpm-e2e", argv: ["pnpm", "test:e2e"], extraArgs: "none" },
    { name: "just-e2e", argv: ["just", "e2e"], extraArgs: "none" },
  ],
};

let dir: string;
let repo: TempRepo;
let commit: CommitSha;
let tools: ToolHarness;
const jobs: CheckJob[] = [];

/** Records each job and answers a failed check without running anything. */
const queue: CheckQueue = {
  pending: 0,
  running: 0,
  isHeavy: async ({ argv }) => argv.join(" ").endsWith("e2e"),
  run: async (job) => {
    jobs.push(job);
    return {
      outcome: "fail",
      command: job.argv.join(" "),
      exitCode: 1,
      timedOut: false,
      head: "1 failed",
      moreLines: 0,
      logPath: "/logs/check.log",
      waitedMs: 0,
      durationMs: 1200,
    };
  },
};

beforeAll(async () => {
  dir = await tempDir("pi-canopy-run-checks-");
  repo = await createTempRepo(join(dir, "repo"));
  await repo.write("a.txt", "a\n");
  commit = repo.commit("initial");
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
      worktrees: createScratchWorktrees({ dataDir: join(dir, "data") }),
      checks: queue,
    }),
  });
});

afterAll(async () => {
  await tools.close();
  await removeDir(dir);
});

describe("run with a check queue (tree-roles FR-S3)", () => {
  it("sends a heavy test command through the queue and returns run_check's result shape", async () => {
    const result = await tools.call("run", { argv: ["vitest", "run", "src/a.test.ts"] });
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.argv).toEqual(["vitest", "run", "src/a.test.ts"]);
    expect(jobs[0]?.cwd).toBe(join(dir, "data", "scratch", "root-1", "thread-1"));
    // An agent's own run is not an acceptance gate (pi-check records the difference).
    expect(jobs[0]?.priority).toBe("adhoc");
    expect(result.isError).toBe(true);
    expect(resultText(result)).toBe(
      "fail: vitest run src/a.test.ts (exit 1, 1.2 s)\n1 failed\nFull log: /logs/check.log",
    );
  });

  it.each([
    ["pnpm-e2e", ["pnpm", "test:e2e"]],
    ["just-e2e", ["just", "e2e"]],
  ])("uses pi-check classification for %s", async (_command, argv) => {
    const before = jobs.length;
    await tools.call("run", { argv });
    expect(jobs).toHaveLength(before + 1);
    expect(jobs.at(-1)?.argv).toEqual(argv);
  });

  it("runs a light command at once, outside the queue", async () => {
    const before = jobs.length;
    const result = await tools.call("run", { argv: ["node", "-e", "console.log('quick')"] });
    expect(jobs).toHaveLength(before);
    expect(resultText(result)).toContain("quick");
  });
});
