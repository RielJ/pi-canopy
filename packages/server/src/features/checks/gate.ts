/**
 * The code gate on `finish()` (tree workflow K4). It runs a Build node's plan `accept` commands
 * through the check queue (U3) in the node's worktree, one after another, and stops at the first
 * command that does not pass. No model call.
 *
 * The gate runs inside the `finish` tool call, so a failure comes back to the node as the tool
 * result and the node fixes it in the same turn. That replaces the plan's "reopen with the failing
 * command" turn with no extra input (decided 2026-11-28, same ladder and budget).
 */
import type { Context } from "@earendil-works/chord/context";
import type { GateFailure, GateRecord, GateResult, GateReuse } from "@pi-canopy/shared/gate/gate";
import { MAX_REOPENS } from "@pi-canopy/shared/threads/thread-doc";
import type { CheckPriority, CheckQueue, CheckResult } from "./check-queue";
import { parseCheckCommand } from "./check-command";

/** Where a node's gate is, for the Checking and Checks-queued statuses. */
export type GateProgress =
  | { readonly state: "queued"; readonly since: number }
  | { readonly state: "checking" };

export type GateRun = {
  readonly result: GateResult;
  readonly failed: readonly GateFailure[];
  /** Commands that passed, in order. */
  readonly passed: readonly string[];
  /** Commands served from the shared pass ledger. */
  readonly reused?: readonly GateReuse[];
};

function reuseOf(command: string, result: CheckResult): GateReuse | undefined {
  if (result.reused === undefined) return undefined;
  return { command, ...result.reused };
}

function failureOf(result: CheckResult): GateFailure {
  return {
    command: result.command,
    outcome: result.outcome === "env" ? "env" : "fail",
    exitCode: result.exitCode,
    head: result.head,
    logPath: result.logPath,
  };
}

/** Run `accept` in `worktree`. No commands: `pass` when manual bars exist, else `none`. */
export async function runGate(input: {
  readonly accept: readonly string[];
  readonly manual: number;
  readonly worktree: string;
  readonly queue: Pick<CheckQueue, "run">;
  /** Default `gate`. Tree workflow U5: reruns for Done nodes wait behind running nodes' gates. */
  readonly priority?: CheckPriority;
  readonly context?: Context;
  /** Bypass reusable passes and collect fresh evidence. */
  readonly force?: boolean;
  readonly progress?: (state: GateProgress | null) => void;
  readonly now?: () => number;
}): Promise<GateRun> {
  const now = input.now ?? Date.now;
  if (input.accept.length === 0) {
    return { result: input.manual > 0 ? "pass" : "none", failed: [], passed: [] };
  }
  const passed: string[] = [];
  const reused: GateReuse[] = [];
  try {
    for (const command of input.accept) {
      const parsed = parseCheckCommand(command);
      if (!parsed.ok) {
        const failure: GateFailure = {
          command,
          outcome: "env",
          exitCode: null,
          head: `The plan's accept command is not one command: ${parsed.reason}.`,
          logPath: "",
        };
        return {
          result: "env",
          failed: [failure],
          passed,
          ...(reused.length === 0 ? {} : { reused }),
        };
      }
      input.progress?.({ state: "queued", since: now() });
      const result = await input.queue.run({
        argv: parsed.argv,
        cwd: input.worktree,
        priority: input.priority ?? "gate",
        onStart: () => input.progress?.({ state: "checking" }),
        ...(input.context === undefined ? {} : { context: input.context }),
        ...(input.force === undefined ? {} : { force: input.force }),
      });
      if (result.outcome !== "pass") {
        return {
          result: result.outcome,
          failed: [failureOf(result)],
          passed,
          ...(reused.length === 0 ? {} : { reused }),
        };
      }
      passed.push(result.command);
      const reusedCommand = reuseOf(command, result);
      if (reusedCommand !== undefined) reused.push(reusedCommand);
    }
    return {
      result: "pass",
      failed: [],
      passed,
      ...(reused.length === 0 ? {} : { reused }),
    };
  } finally {
    input.progress?.(null);
  }
}

/**
 * The gate record after `run` for launch `requestId`. A failure counts against the node's retry
 * budget, which it shares with the parent's reopens: once failures and reopens together pass
 * `MAX_REOPENS`, or on `env` or `none`, the parent decides.
 */
export function gateRecord(input: {
  readonly run: GateRun;
  readonly requestId: string;
  readonly prior: GateRecord | undefined;
  readonly reopens: number;
  readonly filesOutsideOwns: readonly string[];
  readonly manual: number;
  readonly at: number;
}): GateRecord {
  const priorFailures = input.prior?.requestId === input.requestId ? input.prior.failures : 0;
  const failures = priorFailures + (input.run.result === "fail" ? 1 : 0);
  const toParent =
    input.run.result === "env" ||
    input.run.result === "none" ||
    (input.run.result === "fail" && failures + input.reopens > MAX_REOPENS);
  return {
    result: input.run.result,
    requestId: input.requestId,
    failures,
    toParent,
    failed: [...input.run.failed],
    ...(input.run.reused === undefined ? {} : { reused: [...input.run.reused] }),
    filesOutsideOwns: [...input.filesOutsideOwns],
    manual: input.manual,
    at: input.at,
  };
}

/** Retries the node has left after `record`; 0 once the parent decides. */
export function retriesLeft(record: GateRecord, reopens: number): number {
  if (record.toParent) return 0;
  // The failure that pushes failures + reopens past MAX_REOPENS goes to the parent.
  return Math.max(0, MAX_REOPENS + 1 - record.failures - reopens);
}

/**
 * Who decides once the node stops. Tree-roles FR-P4: only a `feature_build` node has a parent
 * that judges it (with `reopen_child`); any other Build node is judged by the user.
 */
export type Judge = "parent" | "user";

function upper(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

/** The `finish` tool's text for a gate that did not pass. */
export function gateFailureText(record: GateRecord, reopens: number, judge: Judge): string {
  const who = judge === "parent" ? "your parent" : "the user";
  const [first] = record.failed;
  if (record.result === "none") {
    return `This node has no accept commands or manual bars in the plan, so the server cannot check it. ${upper(who)} judges the work. Stop here.`;
  }
  if (record.review?.verdict === "fix") {
    const said = `A reviewer checked your manual bars: ${record.review.feedback}`;
    if (record.toParent) {
      return `${said}\nYour retries are used up, so ${who} decides. Stop here.`;
    }
    const left = retriesLeft(record, reopens);
    return `${said}\nFix it, commit, and call finish again (${left} ${left === 1 ? "retry" : "retries"} left).`;
  }
  if (first === undefined) return "The gate did not pass.";
  const what =
    first.exitCode === null
      ? `\`${first.command}\` did not run to an exit`
      : `\`${first.command}\` exited ${first.exitCode}`;
  const head = first.head.trim() === "" ? "" : `\nFirst lines:\n${first.head.trimEnd()}`;
  const log = first.logPath === "" ? "" : `\nFull log: ${first.logPath}`;
  if (record.result === "env") {
    return `The gate could not run: ${what}. This looks like an environment problem, not your code, so ${who} decides. Stop here.${head}${log}`;
  }
  if (record.toParent) {
    return `The gate failed again: ${what}. Your retries are used up, so ${who} decides. Stop here.${head}${log}`;
  }
  const left = retriesLeft(record, reopens);
  return `The gate failed: ${what}.${head}${log}\nFix it, commit, and call finish again (${left} ${left === 1 ? "retry" : "retries"} left).`;
}
