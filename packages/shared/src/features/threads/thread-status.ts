import { z } from "zod";

/**
 * Derived thread status (spec FR-12, extended by §12.3 and §12.4). The server computes it with
 * `deriveStatus` from the graph projection; it is never stored, and clients never compute it.
 *
 * The union is complete for v1 so later milestones only produce more variants, not new shapes.
 * M1 produces a subset (for example `discussing`, `failed`, `idle`, `archived`).
 */
export const ThreadStatusSchema = z.discriminatedUnion("kind", [
  /** Archived flag set. Hidden by default. */
  z.object({ kind: z.literal("archived") }),
  /** Lifecycle `dropped`. */
  z.object({ kind: z.literal("dropped") }),
  /** Lifecycle `completed`. */
  z.object({ kind: z.literal("done") }),
  /** §12.3: the completion summary runs in the background. Shown as `Completing…`. */
  z.object({ kind: z.literal("completing") }),
  /** Tree workflow K4: the gate runs the node's `accept` commands after `finish`. */
  z.object({ kind: z.literal("checking") }),
  /**
   * Tree workflow U3: the gate waits in the check queue. `since` is when it queued (epoch ms), so
   * the client shows the time waited without the server re-deriving every second.
   */
  z.object({ kind: z.literal("checks_queued"), since: z.int().min(0) }),
  /** Tree workflow C5a: the run is parked on an `ask` to another node in the tree. */
  z.object({
    kind: z.literal("waiting_on_node"),
    nodeId: z.string().min(1),
    title: z.string().min(1),
  }),
  /**
   * Tree workflow C5: the run is parked on an `ask` to its parent. `handedOverFrom` names the node
   * the ask went to first, when the server handed it to the parent after the timeout.
   */
  z.object({
    kind: z.literal("waiting_on_parent"),
    handedOverFrom: z.string().min(1).optional(),
  }),
  /** Build mode and a run is active. */
  z.object({ kind: z.literal("building") }),
  /** Discuss mode and a run is active. */
  z.object({ kind: z.literal("discussing") }),
  /** W10.4: a Split with AI task for this thread is running. A failed split is not a status. */
  z.object({ kind: z.literal("splitting") }),
  /**
   * A feature root's HEAD whose feature branch is merged into base (FR-M3). The feature is
   * finished, so a finished turn on the HEAD no longer needs you.
   */
  z.object({ kind: z.literal("merged") }),
  /** In the build queue. `position` is 1-based (`Queued #n`). */
  z.object({ kind: z.literal("queued"), position: z.int().min(1) }),
  /** The last run ended with `runFailure`, or a completion summary failed. */
  z.object({ kind: z.literal("failed"), reason: z.string() }),
  /**
   * Has an open fork group (`Waiting n/m`): `settled` of `total` branches settled. A Done discuss
   * sub-head with a live descendant shows it too, counting every descendant (tree workflow U1).
   */
  z
    .object({ kind: z.literal("waiting"), settled: z.int().min(0), total: z.int().min(1) })
    .refine((s) => s.settled <= s.total, { message: "settled must not exceed total" }),
  /** At least one dependency is not Done. */
  z.object({ kind: z.literal("waiting_on_sibling") }),
  /** §12.4: a dependency got new commits after this worktree started. Offers Update. */
  z.object({ kind: z.literal("behind_dep") }),
  /** Draft with all dependencies Done. */
  z.object({ kind: z.literal("ready") }),
  /**
   * The user must act. `cause`:
   * - `ask_user`: the agent called `ask_user` (§12.3 default mode).
   * - `approval`: a tool call waits for the user to approve it (`threads/approval.ts`).
   * - `turn_finished`: a turn finished and the thread uses the `text` Needs-you mode (§12.3).
   * - `looping`: two of its parent's verdicts share a failure tag (thread-structure FR-R2).
   * - `reopen_cap`: its parent judged it failed after the last allowed reopen (FR-R1).
   * - `merge_conflict`: a stacked dependency merge conflicted (FR-24, §12.4).
   * - `budget_reached`: a feature root's spend reached its budget; automatic turns in the tree
   *   are paused until you raise it (tree workflow K10).
   * - `edit_blocked`: a Discuss node's edits failed the quick checks or conflicted twice, so they
   *   did not land (tree-roles FR-DE6).
   */
  z.object({
    kind: z.literal("needs_you"),
    cause: z.enum([
      "ask_user",
      "approval",
      "turn_finished",
      "merge_conflict",
      "looping",
      "reopen_cap",
      "budget_reached",
      "edit_blocked",
    ]),
  }),
  /** §12.3: active and idle, and not `needs_you`. */
  z.object({ kind: z.literal("idle") }),
]);

export type ThreadStatus = z.infer<typeof ThreadStatusSchema>;
export type ThreadStatusKind = ThreadStatus["kind"];

/**
 * Every status kind in `deriveStatus` precedence order, first match wins (FR-12).
 * Placement that differs from the FR-12 table:
 * - `completing` sits after `done` (it is a run, more specific than `discussing`).
 * - `needs_you` sits above `behind_dep`, `waiting_on_sibling` and `ready`. A build thread with a
 *   merge conflict usually still has open dependencies, and it must show Needs you (AC-7, FR-24).
 *   A thread waiting on a sibling has not run, so it cannot have asked a question; one list beats
 *   a special rule for the `merge_conflict` cause.
 * - `splitting` sits right after `discussing`, with the running statuses (W10.4): a thread that
 *   is splitting usually has no run of its own, so `discussing` only wins while one also runs.
 * - `behind_dep` sits above `waiting_on_sibling`: the thread can act now (re-sync), so it is the
 *   more useful label.
 * - `merged` sits after the running statuses and above `failed`, `waiting` and `needs_you`: a
 *   merged feature is finished, and its HEAD only shows Discussing while you chat with it again.
 * - `checking`, `checks_queued`, `waiting_on_node` and `waiting_on_parent` sit after `completing`
 *   and above `building`: the server is working for the node, or its run is parked on an ask and
 *   does no work (tree workflow U1). An ask to you ends the turn and shows `needs_you`.
 * - `waiting` steps aside for `needs_you` when you must act (every cause but `turn_finished`): a
 *   HEAD that asks you while its nodes work shows Your turn, not `Waiting n/m`.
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
    case "waiting":
      return `Waiting ${status.settled}/${status.total}`;
    case "waiting_on_sibling":
      return "Waiting on sibling";
    case "behind_dep":
      return "Behind dep";
    case "ready":
      return "Ready";
    case "needs_you":
      // Thread-structure FR-G6: a node its parent judged failed with the same tag twice.
      return status.cause === "looping" ? "Looping" : "Your turn";
    case "idle":
      return "Idle";
    default:
      return assertNever(status);
  }
}
