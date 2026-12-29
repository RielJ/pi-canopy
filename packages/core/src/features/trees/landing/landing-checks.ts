/**
 * Runs the project's saved checks on a node's work before it lands: in the node's own folder, with
 * the branch it lands on merged in. A check that fails the same way on that branch without the
 * node's work does not hold the node up. That second run gets a fresh folder: in the one of the node
 * above, old packages or half-done edits could make it fail too.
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
const KEPT_LINES = 60;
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
      const run = { command, cwd, timeoutMs: limitMs, keptLines: KEPT_LINES, signal };
      const failure = await runCommand(run);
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
      let alreadyFailing: string[] = [];
      try {
        const release = await takeSlot({
          load: commands.test === undefined ? "part" : "full",
          signal,
        });
        try {
          failures = await runAll(wanted, worktree, signal);
          const folder =
            failures.length === 0 || signal.aborted ? undefined : await without(signal);
          if (folder !== undefined) {
            try {
              const failed = failures.map(({ command }) => command);
              const above = await runAll(failed, folder.path, signal);
              // Another exit code is another problem, such as a tool that is missing there.
              alreadyFailing = failed.filter((command, index) =>
                above.some((each) => each.command === command && each.how === failures[index]?.how),
              );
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

      const own = failures.filter(({ command }) => !alreadyFailing.includes(command));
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
