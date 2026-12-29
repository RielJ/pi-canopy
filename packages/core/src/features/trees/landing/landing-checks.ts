/**
 * Runs the project's saved checks on a node's work before it lands: in the node's own folder, with
 * the branch it lands on merged in. A check that fails with the same output on that branch, without
 * the node's work, does not hold the node up. That second run gets a fresh folder: in the one of
 * the node above, old packages or half-done edits could make it fail too.
 *
 * Checks take minutes. They wait in the machine's queue like any heavy command, and they stop when
 * the node moves on or the server stops.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { CheckCommands } from "@pi-canopy/shared/project-setup/project-setup";
import { type CommandFailure, runCommand } from "@/features/previews/run-command";
import type { ThreadRecord } from "../records/thread-records";
import type { CheckRecords } from "./check-records";

const RUN_LIMIT_MS = 10 * 60_000;
/** What the node is shown of a failure, and how much of it is compared. */
const KEPT_LINES = 60;
const KEPT_LINE_LENGTH = 300;
const COMPARED_LINES = 5000;
const COMPARED_LINE_LENGTH = 20_000;
const WATCH_MS = 1000;

/**
 * Waits for room on the machine and answers how to give it back. `full` is a whole test suite.
 * Answers too when the wait was cut short.
 */
export type TakeSlot = (need: {
  readonly load: "part" | "full";
  readonly signal: AbortSignal;
}) => Promise<() => Promise<void>>;

export type CheckVerdict =
  /** `alreadyFailing`: commands that fail on the branch above too. */
  | { readonly kind: "passed"; readonly alreadyFailing: readonly string[] }
  | { readonly kind: "failed"; readonly failures: readonly CommandFailure[] }
  /** The node moved on, or the server stops. */
  | { readonly kind: "stopped" };

export interface LandingChecks {
  check(work: {
    readonly child: ThreadRecord;
    readonly commands: CheckCommands;
    readonly worktree: string;
    /** The commit in the worktree. */
    readonly sha: string;
    /** A fresh folder with the branch above without this work; undefined when there is none. */
    readonly without: (
      signal: AbortSignal,
    ) => Promise<{ readonly path: string; remove(): Promise<void> } | undefined>;
    /** False once the node changed, so its work must not land now. */
    readonly isCurrent: () => boolean;
  }): Promise<CheckVerdict>;
  /** Stops the node's check. None starts until the function it answers is called. */
  pause(threadId: ThreadId): () => void;
  /** Stops the checks that run. No check runs after it. */
  stop(): void;
}

type FailureIn = { readonly failure: CommandFailure; readonly folder: string };

/**
 * `a.ts:12:5`, `a.ts:12: text`, `a.ts(12,5)`, and the `12:5` that starts a line below its file's
 * name. Not a bare `a.ts:12`, which can be the count of `grep -c`.
 */
const POSITION = /(?<=\.\w+)(?::\d+(?::\d+\b|(?=:))|\(\d+,\d+\))|^\s*\d+:\d+\b/g;
/** `1.2s`, `350 ms`, `09:53:41`. */
const TIME = /\b\d+(?:\.\d+)?\s?m?s\b|\b\d\d:\d\d:\d\d\b/g;

/**
 * Without what differs between two runs of the same failure: the folder, positions and times. Other
 * numbers stay: a count can be all that tells of a new error.
 */
const comparableLines = ({ failure, folder }: FailureIn): string[] =>
  failure.output
    .split("\n")
    .map((line) => line.replaceAll(folder, "").replaceAll(TIME, "").replaceAll(POSITION, ""));

/**
 * Whether nothing in the output shows that the node's work adds to how the branch above fails. The
 * exit code alone does not say: `make` ends with 2 for a type error and for a missing tool. A check
 * that does not print what it found can still hide a new error; the note to the parent says so.
 */
function addsNothing(own: FailureIn, above: FailureIn): boolean {
  if (own.failure.how !== above.failure.how) return false;
  // Cut off: a new error can be in what is missing.
  const shown = own.failure.output.split("\n");
  if (shown.length >= COMPARED_LINES) return false;
  if (shown.some((line) => line.length >= COMPARED_LINE_LENGTH)) return false;
  const lines = comparableLines(own);
  const left = new Map<string, number>();
  for (const line of comparableLines(above)) left.set(line, (left.get(line) ?? 0) + 1);
  return lines.every((line) => {
    const count = left.get(line) ?? 0;
    left.set(line, count - 1);
    return count > 0;
  });
}

const shortened = (failure: CommandFailure): CommandFailure => ({
  ...failure,
  output: failure.output
    .split("\n")
    .slice(-KEPT_LINES)
    .map((line) => line.slice(0, KEPT_LINE_LENGTH))
    .join("\n"),
});

export function createLandingChecks({
  records,
  takeSlot = async () => async () => {},
  limitMs = RUN_LIMIT_MS,
}: {
  records: Pick<CheckRecords, "passed" | "failed">;
  takeSlot?: TakeSlot | undefined;
  limitMs?: number | undefined;
}): LandingChecks {
  const closing = new AbortController();
  /** The last verdict per node: every kick of its tree asks again. */
  const verdicts = new Map<ThreadId, { readonly key: string; readonly verdict: CheckVerdict }>();
  const running = new Map<ThreadId, AbortController>();
  /** How many callers paused each node. */
  const paused = new Map<ThreadId, number>();

  async function runAll(
    commands: readonly string[],
    cwd: string,
    signal: AbortSignal,
  ): Promise<CommandFailure[]> {
    const failures: CommandFailure[] = [];
    // One after another: together they hold one place in the queue.
    for (const command of commands) {
      if (signal.aborted) break;
      const failure = await runCommand({
        command,
        cwd,
        timeoutMs: limitMs,
        keptLines: COMPARED_LINES,
        keptLineLength: COMPARED_LINE_LENGTH,
        signal,
      });
      if (failure !== undefined) failures.push(failure);
    }
    return failures;
  }

  return {
    async check({ child, commands, worktree, sha, without, isCurrent }) {
      const wanted = [commands.typecheck, commands.lint, commands.test].filter(
        (command) => command !== undefined,
      );
      if (paused.has(child.id)) return { kind: "stopped" };
      // A message to the node may have changed what the check depends on outside git.
      const key = JSON.stringify([sha, child.messageCount, wanted]);
      const known = verdicts.get(child.id);
      if (known?.key === key) return known.verdict;

      const moved = new AbortController();
      running.set(child.id, moved);
      const signal = AbortSignal.any([closing.signal, moved.signal]);
      const watch = setInterval(() => {
        if (!isCurrent()) moved.abort();
      }, WATCH_MS);
      watch.unref();
      let failures: CommandFailure[];
      const alreadyFailing: string[] = [];
      try {
        const release = await takeSlot({
          load: commands.test === undefined ? "part" : "full",
          signal,
        });
        try {
          failures = await runAll(wanted, worktree, signal);
          // One that was stopped cannot be compared, so it is not run again.
          const failed = failures.flatMap((each) => (each.isFinished ? [each.command] : []));
          const folder = failed.length === 0 || signal.aborted ? undefined : await without(signal);
          if (folder !== undefined) {
            try {
              const above = await runAll(failed, folder.path, signal);
              failures = failures.map((failure) => {
                const other = above.find(({ command }) => command === failure.command);
                if (other === undefined) return failure;
                const there = { failure: other, folder: folder.path };
                if (addsNothing({ failure, folder: worktree }, there)) {
                  alreadyFailing.push(failure.command);
                  return failure;
                }
                const how = `${failure.how} (it fails on the branch above too, with other output)`;
                return { ...failure, how };
              });
            } finally {
              await folder.remove();
            }
          }
        } finally {
          await release();
        }
      } finally {
        clearInterval(watch);
        running.delete(child.id);
      }
      if (signal.aborted || !isCurrent()) return { kind: "stopped" };

      const own = failures
        .filter(({ command }) => !alreadyFailing.includes(command))
        .map(shortened);
      const verdict: CheckVerdict =
        own.length === 0 ? { kind: "passed", alreadyFailing } : { kind: "failed", failures: own };
      verdicts.set(child.id, { key, verdict });
      if (verdict.kind === "passed") records.passed(child.id, alreadyFailing);
      else {
        records.failed(
          child.id,
          own.map(({ command }) => command),
        );
      }
      return verdict;
    },
    pause(threadId) {
      paused.set(threadId, (paused.get(threadId) ?? 0) + 1);
      running.get(threadId)?.abort();
      return () => {
        const left = (paused.get(threadId) ?? 1) - 1;
        if (left > 0) paused.set(threadId, left);
        else paused.delete(threadId);
      };
    },
    stop: () => closing.abort(),
  };
}
