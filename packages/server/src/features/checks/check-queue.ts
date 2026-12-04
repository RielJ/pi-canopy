/**
 * The check queue (tree workflow U3): every gate, regression rerun and `run_check` call runs here,
 * so parallel nodes cannot overload the machine with test runs. No model is involved anywhere.
 *
 * - FIFO within a priority, with a concurrency cap of `max(1, floor(cpus / 4))` by default.
 *   `gate` jobs (running nodes waiting on their checks) go before `rerun` jobs (main-merge and
 *   regression reruns). `p-queue` keeps the order and the cap.
 * - When `PI_CHECK_BIN` is configured, jobs run through the shared `pi-check` ledger and lock
 *   pipeline. Without it, jobs run directly for development and tests.
 * - One job per worktree at a time. A job takes its worktree's lock before it joins the queue, so a
 *   job waiting on another job's worktree never holds a slot.
 * - Commands run with no shell (`stream`, which kills the process group on timeout). The full
 *   output goes to a log file; the result keeps the first 40 lines.
 */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import PQueue from "p-queue";
import { z } from "zod";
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
  readonly callerRef?: string;
  readonly label?: string;
  readonly force?: boolean;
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
  readonly reused?: {
    readonly at: number;
    readonly callerRef?: string;
    readonly label?: string;
    readonly logPath: string;
    readonly durationMs: number;
  };
  readonly contended?: {
    readonly overlapped: readonly string[];
    readonly firstExitCode: number | null;
  };
};

export type CheckQueueOptions = {
  /** Where full logs go. Created on first use. */
  readonly logDir: string;
  /** Default `max(1, floor(cpus / 4))`. */
  readonly concurrency?: number;
  readonly cpus?: () => number;
  /** Shared runner. Default: `PI_CHECK_BIN`; unset runs commands directly. */
  readonly piCheckBin?: string;
  readonly now?: () => number;
};

export const HEAD_LINES = 40;
const DEFAULT_TIMEOUT_SECONDS = 600;
const PI_CHECK_PREFIX = "pi-check: ";

const PiCheckStatusSchema = z.object({
  v: z.literal(1),
  outcome: z.enum(["pass", "fail", "timeout", "contended", "bypassed", "lease-killed", "reused"]),
  exitCode: z.number().int().nullable(),
  key: z.string().optional(),
  reused: z
    .object({
      at: z.number(),
      callerRef: z.string().optional(),
      label: z.string().optional(),
      logPath: z.string(),
      durationMs: z.number(),
    })
    .optional(),
  contended: z
    .object({
      overlapped: z.array(z.string()),
      firstExitCode: z.number().int().nullable(),
    })
    .optional(),
  waitMs: z.number().nonnegative().optional(),
  logPath: z.string().optional(),
});

type PiCheckStatus = z.infer<typeof PiCheckStatusSchema>;

const PiCheckResolveSchema = z.object({
  classification: z.object({ safe: z.boolean() }),
});
/** Output that means the environment, not the code, is broken. */
const ENV_OUTPUT =
  /Cannot find module|ERR_MODULE_NOT_FOUND|command not found|ERR_PNPM_NO_OFFLINE_TARBALL|ERR_PNPM_OUTDATED_LOCKFILE|ERR_PNPM_UNSAFE_TASK_RUN_STATE_PATH/;

/** `p-queue` runs higher numbers first. */
const PRIORITY: Readonly<Record<CheckPriority, number>> = { gate: 1, rerun: 0 };

export function defaultConcurrency(cpus: number): number {
  return Math.max(1, Math.floor(cpus / 4));
}

function parsePiCheckStatus(line: string): PiCheckStatus | undefined {
  if (!line.startsWith(PI_CHECK_PREFIX)) return undefined;
  const parsed = PiCheckStatusSchema.safeParse(
    (() => {
      try {
        return JSON.parse(line.slice(PI_CHECK_PREFIX.length));
      } catch {
        return undefined;
      }
    })(),
  );
  return parsed.success ? parsed.data : undefined;
}

function piCheckArgv(input: {
  readonly bin: string;
  readonly job: CheckJob;
  readonly timeoutSeconds: number;
}): readonly [string, ...string[]] {
  return [
    input.bin,
    "run",
    "--caller",
    "canopy",
    "--caller-ref",
    input.job.callerRef ?? `pid:${process.pid}`,
    "--timeout",
    String(input.timeoutSeconds),
    "--priority",
    input.job.priority,
    ...(input.job.label === undefined ? [] : ["--label", input.job.label]),
    ...(input.job.force === true ? ["--force"] : []),
    "--",
    ...input.job.argv,
  ];
}

async function resolveHeavy(input: {
  readonly bin: string;
  readonly argv: readonly [string, ...string[]];
  readonly cwd: string;
}): Promise<boolean> {
  const stdout = await new Promise<string>((resolve, reject) => {
    execFile(
      input.bin,
      ["resolve", "--json", "--", ...input.argv],
      { cwd: input.cwd, encoding: "utf8", timeout: 10_000 },
      (error, output) => {
        if (error !== null) reject(error);
        else resolve(output);
      },
    );
  });
  const decoded = (() => {
    try {
      return JSON.parse(stdout);
    } catch {
      return undefined;
    }
  })();
  const parsed = PiCheckResolveSchema.safeParse(decoded);
  if (!parsed.success) throw new Error("pi-check resolve returned invalid JSON");
  return !parsed.data.classification.safe;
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
  isHeavy(input: {
    readonly argv: readonly [string, ...string[]];
    readonly cwd: string;
  }): Promise<boolean>;
  /** Jobs waiting for a slot (not counting jobs waiting on a worktree lock). */
  readonly pending: number;
  /** Jobs holding a slot, including ones waiting on load. */
  readonly running: number;
};

export function createCheckQueue(options: CheckQueueOptions): CheckQueue {
  const cpus = options.cpus ?? availableParallelism;
  const now = options.now ?? Date.now;
  const piCheckBin = options.piCheckBin ?? process.env.PI_CHECK_BIN;
  const queue = new PQueue({ concurrency: options.concurrency ?? defaultConcurrency(cpus()) });
  /** The tail of each worktree's chain of jobs. */
  const locks = new Map<string, Promise<void>>();

  async function execute(job: CheckJob, submittedAt: number): Promise<CheckResult> {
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
    let piCheckStatus: PiCheckStatus | undefined;
    const takeLine = (line: string) => {
      const status = parsePiCheckStatus(line);
      if (status !== undefined) {
        piCheckStatus = status;
        return;
      }
      if (head.length < HEAD_LINES) head.push(line);
      else moreLines += 1;
      if (!envOutput && ENV_OUTPUT.test(line)) envOutput = true;
    };
    const timeoutSeconds = job.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS;
    const result = await stream({
      argv:
        piCheckBin === undefined ? job.argv : piCheckArgv({ bin: piCheckBin, job, timeoutSeconds }),
      cwd: job.cwd,
      timeoutSeconds: piCheckBin === undefined ? timeoutSeconds : timeoutSeconds + 30,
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
    const processExitCode = result.kind === "exited" ? result.exitCode : null;
    const exitCode = piCheckStatus?.exitCode ?? processExitCode;
    const timedOut =
      piCheckStatus?.outcome === "timeout" ||
      (result.kind === "failed" && result.code === "timeout");
    const spawnFailed = piCheckStatus === undefined && result.kind === "failed" && !timedOut;
    if (result.kind === "failed") takeLine(`[check] ${result.message}`);
    const outcome =
      piCheckStatus?.outcome === "pass" || piCheckStatus?.outcome === "reused"
        ? "pass"
        : classifyCheck({ exitCode, spawnFailed, envOutput });
    return {
      outcome,
      command: job.argv.join(" "),
      exitCode,
      timedOut,
      head: head.join("\n"),
      moreLines,
      logPath: piCheckStatus?.logPath ?? logPath,
      waitedMs: waitedMs + (piCheckStatus?.waitMs ?? 0),
      durationMs: now() - startedAt,
      ...(piCheckStatus?.reused === undefined
        ? {}
        : {
            reused: {
              at: piCheckStatus.reused.at,
              ...(piCheckStatus.reused.callerRef === undefined
                ? {}
                : { callerRef: piCheckStatus.reused.callerRef }),
              ...(piCheckStatus.reused.label === undefined
                ? {}
                : { label: piCheckStatus.reused.label }),
              logPath: piCheckStatus.reused.logPath,
              durationMs: piCheckStatus.reused.durationMs,
            },
          }),
      ...(piCheckStatus?.contended === undefined ? {} : { contended: piCheckStatus.contended }),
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
    isHeavy: (input) =>
      piCheckBin === undefined
        ? Promise.resolve(false)
        : resolveHeavy({ bin: piCheckBin, ...input }).catch(() => true),
    get pending() {
      return queue.size;
    },
    get running() {
      return queue.pending;
    },
  };
}
