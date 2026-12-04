import { access, chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { classifyCheck, createCheckQueue, HEAD_LINES, type CheckJob } from "./check-queue";
import { findPiCheckBin } from "./pi-check-bin";

let dir: string;
const ORIGINAL_PI_CHECK_BIN = process.env.PI_CHECK_BIN;
const detectedPiCheck = findPiCheckBin();
const REAL_PI_CHECK_BIN = detectedPiCheck.kind === "found" ? detectedPiCheck.bin : undefined;

beforeEach(async () => {
  process.env.PI_CHECK_BIN = "off";
  dir = await mkdtemp(join(tmpdir(), "check-queue-"));
});

afterEach(async () => {
  if (ORIGINAL_PI_CHECK_BIN === undefined) delete process.env.PI_CHECK_BIN;
  else process.env.PI_CHECK_BIN = ORIGINAL_PI_CHECK_BIN;
  await rm(dir, { recursive: true, force: true });
});

function node(script: string): readonly [string, ...string[]] {
  return [process.execPath, "-e", script];
}

/** A job in a fixture worktree. */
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

  it("does not keep a second scheduler in canopy", async () => {
    await worktrees("a", "b");
    const queue = createCheckQueue({ logDir: join(dir, "logs") });
    const first = queue.run(job("a", "setTimeout(() => {}, 50)"));
    const second = queue.run(job("b", "setTimeout(() => {}, 50)"));
    expect(queue.pending).toBe(0);
    expect(queue.running).toBe(2);
    await Promise.all([first, second]);
    expect(queue.running).toBe(0);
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

  it.runIf(REAL_PI_CHECK_BIN !== undefined)(
    "parses the real pi-check producer contract",
    async () => {
      await worktrees("contract");
      const queue = createCheckQueue({
        logDir: join(dir, "logs"),
        piCheckBin: REAL_PI_CHECK_BIN,
      });
      const result = await queue.run(job("contract", "console.log('real contract')"));
      expect(result).toMatchObject({ outcome: "pass", exitCode: 0 });
      expect(result.head).toContain("real contract");
      expect(result.head).not.toContain("pi-check: {");
    },
  );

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
