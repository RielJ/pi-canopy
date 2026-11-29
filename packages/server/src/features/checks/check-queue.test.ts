import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  classifyCheck,
  createCheckQueue,
  defaultConcurrency,
  HEAD_LINES,
  type CheckJob,
} from "./check-queue";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "check-queue-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function node(script: string): readonly [string, ...string[]] {
  return [process.execPath, "-e", script];
}

/** A job in its own worktree, so the per-worktree lock does not serialize it. */
function job(name: string, script: string, extra: Partial<CheckJob> = {}): CheckJob {
  return { argv: node(script), cwd: join(dir, name), priority: "gate", ...extra };
}

async function worktrees(...names: string[]): Promise<void> {
  const { mkdir } = await import("node:fs/promises");
  await Promise.all(names.map((name) => mkdir(join(dir, name), { recursive: true })));
}

// Each test spawns real node processes; under the full parallel suite they need more than 5 s.
describe("createCheckQueue", { timeout: 20_000 }, () => {
  it("passes, fails, keeps the first lines and writes the full log", async () => {
    await worktrees("a", "b");
    const queue = createCheckQueue({
      logDir: join(dir, "logs"),
      concurrency: 2,
      loadAverage: () => 0,
    });
    const many = `for (let i = 0; i < ${HEAD_LINES + 5}; i++) console.log("line " + i)`;
    const [pass, fail] = await Promise.all([
      queue.run(job("a", many)),
      queue.run(job("b", "console.error('boom'); process.exit(3)")),
    ]);
    expect(pass.outcome).toBe("pass");
    expect(pass.exitCode).toBe(0);
    expect(pass.head.split("\n")).toHaveLength(HEAD_LINES);
    expect(pass.moreLines).toBe(5);
    expect(await readFile(pass.logPath, "utf8")).toContain(`line ${HEAD_LINES + 4}`);
    expect(fail).toMatchObject({ outcome: "fail", exitCode: 3, head: "boom" });
  });

  it("runs jobs of one priority in submit order under the cap", async () => {
    await worktrees("a", "b", "c");
    const queue = createCheckQueue({
      logDir: join(dir, "logs"),
      concurrency: 1,
      loadAverage: () => 0,
    });
    const started: string[] = [];
    const runs = ["a", "b", "c"].map((name) =>
      queue.run(job(name, "setTimeout(() => {}, 30)", { onStart: () => started.push(name) })),
    );
    expect(queue.running + queue.pending).toBeLessThanOrEqual(3);
    await Promise.all(runs);
    expect(started).toEqual(["a", "b", "c"]);
  });

  it("starts gates before reruns that were queued earlier", async () => {
    await worktrees("busy", "rerun", "gate");
    const queue = createCheckQueue({
      logDir: join(dir, "logs"),
      concurrency: 1,
      loadAverage: () => 0,
    });
    const started: string[] = [];
    const record = (name: string) => () => started.push(name);
    const busy = queue.run(job("busy", "setTimeout(() => {}, 50)", { onStart: record("busy") }));
    // Let the first job take the only slot before the others arrive.
    await new Promise((resolve) => setTimeout(resolve, 10));
    const rerun = queue.run(job("rerun", "", { priority: "rerun", onStart: record("rerun") }));
    const gate = queue.run(job("gate", "", { priority: "gate", onStart: record("gate") }));
    await Promise.all([busy, rerun, gate]);
    expect(started).toEqual(["busy", "gate", "rerun"]);
  });

  it("runs one job per worktree at a time", async () => {
    await worktrees("shared");
    const queue = createCheckQueue({
      logDir: join(dir, "logs"),
      concurrency: 4,
      loadAverage: () => 0,
    });
    const marker = join(dir, "shared", "marker");
    // Each job fails if the marker exists (another job is inside), then creates and removes it.
    const script = `const fs = require("fs");
      if (fs.existsSync(${JSON.stringify(marker)})) process.exit(9);
      fs.writeFileSync(${JSON.stringify(marker)}, "");
      setTimeout(() => fs.rmSync(${JSON.stringify(marker)}), 40);`;
    const results = await Promise.all([1, 2, 3].map(() => queue.run(job("shared", script))));
    expect(results.map((result) => result.outcome)).toEqual(["pass", "pass", "pass"]);
  });

  it("times out a command and reports it as a failure", async () => {
    await worktrees("a");
    const queue = createCheckQueue({ logDir: join(dir, "logs"), loadAverage: () => 0 });
    const result = await queue.run(job("a", "setInterval(() => {}, 1000)", { timeoutSeconds: 1 }));
    expect(result).toMatchObject({ outcome: "fail", timedOut: true, exitCode: null });
  });

  it("classifies a missing program and a missing module as env", async () => {
    await worktrees("a", "b");
    const queue = createCheckQueue({
      logDir: join(dir, "logs"),
      concurrency: 2,
      loadAverage: () => 0,
    });
    const [missingProgram, missingModule] = await Promise.all([
      queue.run({ argv: ["pi-canopy-no-such-program"], cwd: join(dir, "a"), priority: "gate" }),
      queue.run(job("b", "require('pi-canopy-no-such-module')")),
    ]);
    expect(missingProgram.outcome).toBe("env");
    expect(missingModule.outcome).toBe("env");
  });

  it("classifies pnpm refusing a symlinked node_modules as env", async () => {
    await worktrees("a");
    const queue = createCheckQueue({ logDir: join(dir, "logs"), loadAverage: () => 0 });
    // pnpm's real output in a scratch worktree whose node_modules was a symlink (thread 850).
    const refusal = queue.run(
      job("a", "console.error('Error: ERR_PNPM_UNSAFE_TASK_RUN_STATE_PATH'); process.exit(1)"),
    );
    expect((await refusal).outcome).toBe("env");
  });

  it("waits while the load is high, then runs anyway after the maximum wait", async () => {
    await worktrees("a");
    let clock = 0;
    const queue = createCheckQueue({
      logDir: join(dir, "logs"),
      cpus: () => 4,
      loadAverage: () => 8,
      maxLoadWaitMs: 120_000,
      loadPollMs: 1_000,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
    });
    let waited = -1;
    const result = await queue.run(
      job("a", "", { onStart: ({ waitedMs }) => (waited = waitedMs) }),
    );
    expect(result.outcome).toBe("pass");
    expect(waited).toBe(120_000);
    expect(result.waitedMs).toBe(120_000);
  });

  it("starts at once when the load is below the CPU count", async () => {
    await worktrees("a");
    const queue = createCheckQueue({
      logDir: join(dir, "logs"),
      cpus: () => 4,
      loadAverage: () => 1,
      now: () => 0,
      sleep: () => Promise.reject(new Error("should not wait")),
    });
    expect((await queue.run(job("a", ""))).waitedMs).toBe(0);
  });
});

describe("defaultConcurrency", () => {
  it("is a quarter of the CPUs, at least one", () => {
    expect(defaultConcurrency(1)).toBe(1);
    expect(defaultConcurrency(7)).toBe(1);
    expect(defaultConcurrency(16)).toBe(4);
  });
});

describe("classifyCheck", () => {
  it("separates code failures from environment failures", () => {
    expect(classifyCheck({ exitCode: 0, spawnFailed: false, envOutput: false })).toBe("pass");
    expect(classifyCheck({ exitCode: 1, spawnFailed: false, envOutput: false })).toBe("fail");
    expect(classifyCheck({ exitCode: 1, spawnFailed: false, envOutput: true })).toBe("env");
    expect(classifyCheck({ exitCode: 127, spawnFailed: false, envOutput: false })).toBe("env");
    expect(classifyCheck({ exitCode: null, spawnFailed: true, envOutput: false })).toBe("env");
    expect(classifyCheck({ exitCode: null, spawnFailed: false, envOutput: false })).toBe("fail");
  });
});
