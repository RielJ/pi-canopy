/**
 * The code gate on `finish()` (tree workflow K4): the server runs a Build node's plan `accept`
 * commands in its worktree and records the result on the thread doc. The node fixes its own
 * failures up to `MAX_REOPENS` times (shared with the parent's `reopen_child` budget); the next
 * failure, an environment failure, or a node with no bar goes to the parent.
 */
import { z } from "zod";

/**
 * - `pass`: every `accept` command exited 0 (or the node has only `acceptManual` bars).
 * - `fail`: a command ran and failed, or the reviewer found an `acceptManual` bar unmet (K8).
 * - `env`: a command could not run as written (missing program or module, failed install, or an
 *   `accept` entry that is not one command). The parent decides, not the node.
 * - `none`: an old plan's node with no bar at all. The parent judges it.
 */
export const GATE_RESULTS = ["pass", "fail", "env", "none"] as const;
export const GateResultSchema = z.enum(GATE_RESULTS);
export type GateResult = z.infer<typeof GateResultSchema>;

/** One `accept` command that did not pass. */
export const GateFailureSchema = z.strictObject({
  command: z.string().min(1),
  outcome: z.enum(["fail", "env"]),
  exitCode: z.int().nullable(),
  /** The first lines of its output. */
  head: z.string(),
  /** The full output; empty when the command never started. */
  logPath: z.string(),
});
export type GateFailure = z.infer<typeof GateFailureSchema>;

export const GateReuseSchema = z.strictObject({
  command: z.string().min(1),
  at: z.number(),
  callerRef: z.string().optional(),
  label: z.string().optional(),
  logPath: z.string(),
  durationMs: z.number().nonnegative(),
});
export type GateReuse = z.infer<typeof GateReuseSchema>;

/**
 * Tree workflow K8: a fresh-context reviewer's verdict on the node's `acceptManual` bars, run by
 * `finish` once the commands pass.
 * - `approve`: every bar the reviewer judges is met (or every bar needs you).
 * - `fix`: a bar is unmet; `feedback` says what. It counts as a gate failure.
 * - `error`: the review could not run or its reply was unreadable. The parent judges.
 */
export const ReviewRecordSchema = z.strictObject({
  verdict: z.enum(["approve", "fix", "error"]),
  feedback: z.string(),
  /** Bars only you can judge (`needsYou`); the node pings you about them. */
  needsYou: z.array(z.string()),
});
export type ReviewRecord = z.infer<typeof ReviewRecordSchema>;

/**
 * Tree workflow K8: the area review a sub-head gets before the server rolls it up, when it has 2 or
 * more Build children or its plan branch sets `review: true`.
 * - `approve`: the roll-up goes ahead.
 * - `reopen`: the reviewer reopened children through the parent's `reopen_child` budget. The
 *   roll-up waits; a reopened child's next note changes `signature`, which starts a fresh review.
 * - `error`: the review could not run. The roll-up goes ahead and says so.
 */
export const AreaReviewSchema = z.strictObject({
  /** The reviewed children and their notes (`childId:noteId`, joined); one review per signature. */
  signature: z.string().min(1),
  verdict: z.enum(["approve", "reopen", "error"]),
  /** What the reviewer said: its reopen feedback, or why it could not run. */
  feedback: z.string(),
  at: z.number(),
});
export type AreaReview = z.infer<typeof AreaReviewSchema>;

export const GateRecordSchema = z.strictObject({
  result: GateResultSchema,
  /** The build launch (`ThreadDoc.build.requestId`) this gate belongs to; failures count per launch. */
  requestId: z.string().min(1),
  /** Gate runs of this launch that ended `fail`. */
  failures: z.int().min(0),
  /** The parent decides: retries used up, `env`, or `none`. */
  toParent: z.boolean(),
  /** The commands that did not pass in the latest run. */
  failed: z.array(GateFailureSchema),
  /** Commands served by a reusable pass in the shared check ledger. */
  reused: z.array(GateReuseSchema).optional(),
  /** Changed files outside the node's `owns`: listed, never a failure. */
  filesOutsideOwns: z.array(z.string()),
  /** `acceptManual` bars left for a reviewer (K8) or you. */
  manual: z.int().min(0),
  /** K8: the review of the manual bars. Absent: no reviewer ran. */
  review: ReviewRecordSchema.optional(),
  at: z.number(),
});
export type GateRecord = z.infer<typeof GateRecordSchema>;

/** Tree workflow U4a: conflicted landings a node may resolve itself before the parent decides. */
export const MAX_LANDING_RESOLUTIONS = 2;

/**
 * Tree workflow U4a: how a Build node's latest `finish()` landed on its parent branch.
 * - `sha`: the node's commit the parent branch now points at. Absent: it has not landed.
 * - `conflicts`: finishes of this launch whose merge of the parent branch conflicted. They do not
 *   use the gate's retries. Past {@link MAX_LANDING_RESOLUTIONS} failed resolutions, `toParent`.
 * - `skipped`: the parent branch was checked out somewhere, so the node integrates after it is Done.
 */
export const LandingRecordSchema = z.strictObject({
  requestId: z.string().min(1),
  branch: z.string().min(1),
  sha: z.string().min(1).optional(),
  conflicts: z.int().min(0),
  /** The files of the latest conflict. */
  files: z.array(z.string()),
  toParent: z.boolean(),
  skipped: z.boolean().optional(),
  at: z.number(),
});
export type LandingRecord = z.infer<typeof LandingRecordSchema>;

/** The gate ended for this launch: it passed, or the parent decides. */
export function gateSettled(gate: GateRecord | undefined): boolean {
  return gate !== undefined && (gate.result === "pass" || gate.toParent);
}

/** The node's gate needs its parent (K5): it ended `fail` after retries, `env`, or `none`. */
export function gateNeedsParent(gate: GateRecord | undefined): boolean {
  return gate !== undefined && gate.toParent;
}

/**
 * U1 (web): the gate as the chat header shows it, one line. `failed` is the first command that did
 * not pass; absent on a pass, or when only a reviewer's verdict failed.
 */
export const GateViewSchema = z.strictObject({
  result: GateResultSchema,
  failed: z.string().min(1).optional(),
  reused: z.array(GateReuseSchema).optional(),
});
export type GateView = z.infer<typeof GateViewSchema>;

/** U1: the latest gate's failed commands, with the tail of each one's log. */
export const GateLogResponseSchema = z.strictObject({
  entries: z.array(
    z.strictObject({
      command: z.string().min(1),
      exitCode: z.int().nullable(),
      /** The last lines of the command's output; the head when the log is gone. */
      log: z.string(),
    }),
  ),
});
export type GateLogResponse = z.infer<typeof GateLogResponseSchema>;
