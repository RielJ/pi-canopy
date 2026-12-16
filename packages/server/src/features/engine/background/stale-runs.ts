/**
 * After a host crash (or a server restart that lost the host) a run's `run.json` keeps saying
 * `running` for members whose process is gone. The server marks those members failed when it
 * shows the run (option1-rewrite.md "Stale runs"); the file on disk is left alone.
 */
import type { MultiRun } from "./multi-runs-reader";

export const GONE_FAILURE = "the process is gone";

/**
 * `liveSessionFiles`: the `--session` files of the pi children still alive for the session that
 * owns the run. A member counts as live when its session file is among them.
 */
export function markStale(run: MultiRun, liveSessionFiles: ReadonlySet<string>): MultiRun {
  if (!run.members.some((m) => m.status === "running" && !liveSessionFiles.has(m.sessionFile))) {
    return run;
  }
  return {
    ...run,
    members: run.members.map((member) =>
      member.status === "running" && !liveSessionFiles.has(member.sessionFile)
        ? { ...member, status: "error" as const, failure: member.failure ?? GONE_FAILURE }
        : member,
    ),
  };
}
