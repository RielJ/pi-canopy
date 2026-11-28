/**
 * The check queue (tree workflow U3): every gate, regression rerun and `run_check` call runs here,
 * so parallel nodes cannot overload the machine with test runs. No model is involved anywhere.
 *
 * - FIFO within a priority, with a concurrency cap of `max(1, floor(cpus / 4))` by default.
 *   `gate` jobs (running nodes waiting on their checks) go before `rerun` jobs (main-merge and
 *   regression reruns). `p-queue` keeps the order and the cap.
 * - A started job waits while the 1-minute load average is at or above the CPU count, but never
 *   longer than `maxLoadWaitMs` (2 minutes) after it was submitted: on a busy machine a check still
 *   runs, inside the cap.
 * - One job per worktree at a time. A job takes its worktree's lock before it joins the queue, so a
 *   job waiting on another job's worktree never holds a slot.
 * - Commands run with no shell (`stream`, which kills the process group on timeout). The full
 *   output goes to a log file; the result keeps the first 40 lines.
 */
import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir } from "node:fs/promises";
import { availableParallelism, loadavg } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import PQueue from "p-queue";
import { stream } from "@/features/runs/tools/exec";

/** `gate`: a node's checks before it lands. `rerun`: regression and main-merge reruns. */
export type CheckPriority = "gate" | "rerun";

/**
 * `pass`: exit 0. `fail`: the command ran and failed, or timed out. `env`: the command could not
 * run as written (missing program, missing module, failed install); a parent decides, not the node.
 */
export type CheckOutcome = "pass" | "fail" | "env";

export type CheckJob = {
  readonly argv: readonly [string, ...string[]];
  /** The worktree the command runs in. Also the lock key. */
  readonly cwd: string;
  readonly priority: CheckPriority;
  /** Default 10 minutes. */
  readonly timeoutSeconds?: number;
  /** Called when the command starts, with how long the job waited (for "Checks queued"). */
  readonly onStart?: (info: { readonly waitedMs: number }) => void;
  /** Cancelling it kills the command (a stopped run). Default: never cancelled. */
  readonly context?: Context;
};

export type CheckResult = {
  readonly outcome: CheckOutcome;
  /** The command as one line, for messages: `pnpm test`. */
  readonly command: string;
  /** Null when the process never ran to an exit (spawn error, timeout). */
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  /** The first `HEAD_LINES` lines of combined stdout and stderr. */
  readonly head: string;
  /** Lines of output after `head`; they are in the log only. */
  readonly moreLines: number;
  readonly logPath: string;
  /** From submit to start: lock, queue and load waits together. */
  readonly waitedMs: number;
  readonly durationMs: number;
};

export type CheckQueueOptions = {
  /** Where full logs go. Created on first use. */
  readonly logDir: string;
  /** Default `max(1, floor(cpus / 4))`. */
  readonly concurrency?: number;
  readonly cpus?: () => number;
  /** The 1-minute load average. */
  readonly loadAverage?: () => number;
  /** Default 120 000 (2 minutes). */
  readonly maxLoadWaitMs?: number;
  /** How often a job waiting on load checks again. Default 1 000. */
  readonly loadPollMs?: number;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
};

export const HEAD_LINES = 40;
export const DEFAULT_MAX_LOAD_WAIT_MS = 120_000;
const DEFAULT_TIMEOUT_SECONDS = 600;

/** Output that means the environment, not the code, is broken. */
const ENV_OUTPUT =
  /Cannot find module|ERR_MODULE_NOT_FOUND|command not found|ERR_PNPM_NO_OFFLINE_TARBALL|ERR_PNPM_OUTDATED_LOCKFILE|ERR_PNPM_UNSAFE_TASK_RUN_STATE_PATH/;

/** `p-queue` runs higher numbers first. */
const PRIORITY: Readonly<Record<CheckPriority, number>> = { gate: 1, rerun: 0 };

export function defaultConcurrency(cpus: number): number {
  return Math.max(1, Math.floor(cpus / 4));
}

/** Classify a finished command. Exported for the gate, which classifies install failures too. */
export function classifyCheck(input: {
  readonly exitCode: number | null;
  readonly spawnFailed: boolean;
  readonly envOutput: boolean;
}): CheckOutcome {
  if (input.spawnFailed || input.exitCode === 127) return "env";
  if (input.exitCode === 0) return "pass";
  return input.envOutput ? "env" : "fail";
}

export type CheckQueue = {
  run(job: CheckJob): Promise<CheckResult>;
  /** Jobs waiting for a slot (not counting jobs waiting on a worktree lock). */
  readonly pending: number;
  /** Jobs holding a slot, including ones waiting on load. */
  readonly running: number;
};

export function createCheckQueue(options: CheckQueueOptions): CheckQueue {
  const cpus = options.cpus ?? availableParallelism;
  const loadAverage = options.loadAverage ?? (() => loadavg()[0] ?? 0);
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => delay(ms));
  const maxLoadWaitMs = options.maxLoadWaitMs ?? DEFAULT_MAX_LOAD_WAIT_MS;
  const loadPollMs = options.loadPollMs ?? 1_000;
  const queue = new PQueue({ concurrency: options.concurrency ?? defaultConcurrency(cpus()) });
  /** The tail of each worktree's chain of jobs. */
  const locks = new Map<string, Promise<void>>();

  async function waitForLoad(submittedAt: number): Promise<void> {
    while (loadAverage() >= cpus() && now() - submittedAt < maxLoadWaitMs) await sleep(loadPollMs);
  }

  async function execute(job: CheckJob, submittedAt: number): Promise<CheckResult> {
    await waitForLoad(submittedAt);
    const startedAt = now();
    const waitedMs = startedAt - submittedAt;
    job.onStart?.({ waitedMs });
    await mkdir(options.logDir, { recursive: true });
    const logPath = join(options.logDir, `${startedAt}-${randomUUID().slice(0, 8)}.log`);
    const log = createWriteStream(logPath);
    const head: string[] = [];
    let moreLines = 0;
    let partial = "";
    let envOutput = false;
    const takeLine = (line: string) => {
      if (head.length < HEAD_LINES) head.push(line);
      else moreLines += 1;
      if (!envOutput && ENV_OUTPUT.test(line)) envOutput = true;
    };
    const result = await stream({
      argv: job.argv,
      cwd: job.cwd,
      timeoutSeconds: job.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS,
      window: undefined,
      sink: (text) => {
        log.write(text);
        const lines = (partial + text).split("\n");
        partial = lines.pop() ?? "";
        for (const line of lines) takeLine(line);
      },
      context: job.context ?? BACKGROUND_CONTEXT,
    });
    if (partial !== "") takeLine(partial);
    await new Promise<void>((resolve) => log.end(resolve));
    const exitCode = result.kind === "exited" ? result.exitCode : null;
    const timedOut = result.kind === "failed" && result.code === "timeout";
    const spawnFailed = result.kind === "failed" && !timedOut;
    if (result.kind === "failed") takeLine(`[check] ${result.message}`);
    return {
      outcome: classifyCheck({ exitCode, spawnFailed, envOutput }),
      command: job.argv.join(" "),
      exitCode,
      timedOut,
      head: head.join("\n"),
      moreLines,
      logPath,
      waitedMs,
      durationMs: now() - startedAt,
    };
  }

  async function run(job: CheckJob): Promise<CheckResult> {
    const submittedAt = now();
    const previous = locks.get(job.cwd) ?? Promise.resolve();
    let release = () => {};
    const mine = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => mine);
    locks.set(job.cwd, tail);
    try {
      await previous;
      return await queue.add(() => execute(job, submittedAt), {
        priority: PRIORITY[job.priority],
      });
    } finally {
      release();
      if (locks.get(job.cwd) === tail) locks.delete(job.cwd);
    }
  }

  return {
    run,
    get pending() {
      return queue.size;
    },
    get running() {
      return queue.pending;
    },
  };
}
