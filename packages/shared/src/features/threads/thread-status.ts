import type { ThreadStatus, ThreadStatusKind } from "./thread-fields";

/**
 * Every status kind in the server's `deriveStatus` precedence order, first match wins. Placement
 * worth knowing:
 * - `completing` sits after `done` (it is a run, more specific than `discussing`).
 * - `needs_you` sits above `behind_dep`, `waiting_on_sibling` and `ready`: a build thread with a
 *   merge conflict usually still has open dependencies, and it must show Needs you.
 * - `splitting` sits right after `discussing`, with the running statuses.
 * - `behind_dep` sits above `waiting_on_sibling`: the thread can act now (re-sync).
 * - `merged` sits after the running statuses and above `failed`, `waiting` and `needs_you`.
 * - `checking`, `checks_queued`, `waiting_on_node` and `waiting_on_parent` sit after `completing`
 *   and above `building`: the server works for the node, or its run is parked on an ask.
 * - `blocked`, `waiting_on_command` and `waiting` step aside for `needs_you` when you must act
 *   (every cause but `turn_finished`).
 * - `waiting_on_command` sits above `waiting`: the node goes on by itself when its command ends.
 * - `idle` is last (it replaces "not needs you").
 */
export const THREAD_STATUS_PRECEDENCE = [
  "archived",
  "dropped",
  "done",
  "completing",
  "checking",
  "checks_queued",
  "waiting_on_node",
  "waiting_on_parent",
  "building",
  "discussing",
  "splitting",
  "queued",
  "merged",
  "failed",
  "blocked",
  "waiting_on_command",
  "waiting",
  "needs_you",
  "behind_dep",
  "waiting_on_sibling",
  "ready",
  "idle",
] as const satisfies readonly ThreadStatusKind[];

/** Compile-time exhaustiveness check for `switch` default arms. */
export function assertNever(value: never): never {
  throw new Error(`Unexpected value: ${JSON.stringify(value)}`);
}

/** The chip text for a status, as the UI shows it. */
export function formatThreadStatus(status: ThreadStatus): string {
  switch (status.kind) {
    case "archived":
      return "Archived";
    case "dropped":
      return "Dropped";
    case "done":
      return "Done";
    case "completing":
      return "Completing…";
    case "checking":
      return "Checking";
    case "checks_queued":
      return "Checks queued";
    case "waiting_on_node":
      return `Waiting on ${status.title}`;
    case "waiting_on_parent":
      return status.handedOverFrom === undefined
        ? "Waiting on parent"
        : `Waiting on parent (handed over from ${status.handedOverFrom})`;
    case "building":
      return "Building";
    case "discussing":
      return "Discussing";
    case "splitting":
      return "Splitting";
    case "queued":
      return `Queued #${status.position}`;
    case "merged":
      return "Merged";
    case "failed":
      return "Failed";
    case "blocked":
      return "Blocked";
    case "waiting_on_command":
      return "Waiting for its command";
    case "waiting":
      return `Waiting ${status.settled}/${status.total}`;
    case "waiting_on_sibling":
      return "Waiting to start";
    case "behind_dep":
      return "Behind dep";
    case "ready":
      return "Ready";
    case "needs_you":
      // A node its parent judged failed with the same tag twice.
      return status.cause === "looping" ? "Looping" : "Your turn";
    case "idle":
      return "Idle";
    default:
      return assertNever(status);
  }
}
