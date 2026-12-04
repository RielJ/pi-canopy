import { access, chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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

async function fakePiCheck(input: {
  readonly status: Record<string, unknown>;
  readonly output?: string;
  readonly resolveSafe?: boolean;
}): Promise<{ readonly bin: string; readonly calls: string }> {
  const bin = join(dir, `fake-pi-check-${crypto.randomUUID()}`);
  const calls = `${bin}.calls`;
  await writeFile(
    bin,
    `#!/usr/bin/env node
const fs = require("node:fs");
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(process.argv.slice(2)) + "\\n");
if (process.argv[2] === "resolve") {
  process.stdout.write(JSON.stringify({ classification: { safe: ${JSON.stringify(input.resolveSafe ?? false)} } }));
  process.exit(0);
}
process.stdout.write(${JSON.stringify(input.output ?? "")});
process.stderr.write("pi-check: " + ${JSON.stringify(JSON.stringify(input.status))} + "\\n");
process.exit(${JSON.stringify(input.status.exitCode ?? 0)});
`,
  );
  await chmod(bin, 0o755);
  return { bin, calls };
}

// Each test spawns real node processes; under the full parallel suite they need more than 5 s.
describe("createCheckQueue", { timeout: 20_000 }, () => {
  it("passes, fails, keeps the first lines and writes the full log", async () => {
    await worktrees("a", "b");
    const queue = createCheckQueue({
      logDir: join(dir, "logs"),
      concurrency: 2,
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
    const queue = createCheckQueue({ logDir: join(dir, "logs") });
    const result = await queue.run(job("a", "setInterval(() => {}, 1000)", { timeoutSeconds: 1 }));
    expect(result).toMatchObject({ outcome: "fail", timedOut: true, exitCode: null });
  });

  it("classifies a missing program and a missing module as env", async () => {
    await worktrees("a", "b");
    const queue = createCheckQueue({
      logDir: join(dir, "logs"),
      concurrency: 2,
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
    const queue = createCheckQueue({ logDir: join(dir, "logs") });
    // pnpm's real output in a scratch worktree whose node_modules was a symlink (thread 850).
    const refusal = queue.run(
      job("a", "console.error('Error: ERR_PNPM_UNSAFE_TASK_RUN_STATE_PATH'); process.exit(1)"),
    );
    expect((await refusal).outcome).toBe("env");
  });

  it("uses pi-check resolve to classify package scripts and just recipes", async () => {
    await worktrees("a");
    const unsafe = await fakePiCheck({
      status: { v: 1, outcome: "pass", exitCode: 0 },
      resolveSafe: false,
    });
    const safe = await fakePiCheck({
      status: { v: 1, outcome: "pass", exitCode: 0 },
      resolveSafe: true,
    });
    const input = { argv: ["just", "e2e"] as const, cwd: join(dir, "a") };
    await expect(
      createCheckQueue({ logDir: join(dir, "logs"), piCheckBin: unsafe.bin }).isHeavy(input),
    ).resolves.toBe(true);
    await expect(
      createCheckQueue({ logDir: join(dir, "logs"), piCheckBin: safe.bin }).isHeavy(input),
    ).resolves.toBe(false);
    expect(await readFile(unsafe.calls, "utf8")).toContain(
      '["resolve","--json","--","just","e2e"]',
    );
  });

  it("routes configured jobs through pi-check and returns reuse attribution", async () => {
    await worktrees("a");
    const storedLog = join(dir, "stored.log");
    const fake = await fakePiCheck({
      output: "saved output\n",
      status: {
        v: 1,
        outcome: "reused",
        exitCode: 0,
        waitMs: 25,
        logPath: storedLog,
        reused: {
          at: 1_800_000_000_000,
          callerRef: "node:16846",
          label: "pnpm test",
          logPath: storedLog,
          durationMs: 252_000,
        },
      },
    });
    const marker = join(dir, "a", "ran");
    const queue = createCheckQueue({ logDir: join(dir, "logs"), piCheckBin: fake.bin });
    const result = await queue.run({
      ...job("a", `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "")`),
      callerRef: "node:42",
      label: "gate check",
      timeoutSeconds: 90,
      force: true,
    });
    expect(result).toMatchObject({
      outcome: "pass",
      exitCode: 0,
      timedOut: false,
      head: "saved output",
      logPath: storedLog,
      waitedMs: 25,
      reused: { callerRef: "node:16846", durationMs: 252_000 },
    });
    await expect(access(marker)).rejects.toThrow("ENOENT");
    const call = JSON.parse((await readFile(fake.calls, "utf8")).trim());
    expect(call).toEqual([
      "run",
      "--caller",
      "canopy",
      "--caller-ref",
      "node:42",
      "--timeout",
      "90",
      "--priority",
      "gate",
      "--label",
      "gate check",
      "--force",
      "--",
      process.execPath,
      "-e",
      `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "")`,
    ]);
  });

  it("returns contention evidence from pi-check", async () => {
    await worktrees("a");
    const fake = await fakePiCheck({
      status: {
        v: 1,
        outcome: "contended",
        exitCode: 124,
        contended: { overlapped: ["browser:other"], firstExitCode: 124 },
      },
    });
    const queue = createCheckQueue({ logDir: join(dir, "logs"), piCheckBin: fake.bin });
    const result = await queue.run(job("a", ""));
    expect(result).toMatchObject({
      outcome: "fail",
      exitCode: 124,
      contended: { overlapped: ["browser:other"], firstExitCode: 124 },
    });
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
