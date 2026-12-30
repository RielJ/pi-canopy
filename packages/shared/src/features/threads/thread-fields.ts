import { z } from "zod";

/** `head` roots a tree; `fork` and `side_quest` branch off a parent. */
export const ThreadKindSchema = z.enum(["head", "fork", "side_quest"]);
export type ThreadKind = z.infer<typeof ThreadKindSchema>;

/** `discuss` runs read-only; `build` edits code in a worktree. */
export const ThreadModeSchema = z.enum(["discuss", "build"]);
export type ThreadMode = z.infer<typeof ThreadModeSchema>;

export const ThreadLifecycleSchema = z.enum(["draft", "active", "completed", "dropped"]);
export type ThreadLifecycle = z.infer<typeof ThreadLifecycleSchema>;

/** How a closed tree ended. */
export const CloseOutcomeSchema = z.enum(["done", "abandoned"]);
export type CloseOutcome = z.infer<typeof CloseOutcomeSchema>;

/** A tree root's repository. */
export const RepoSchema = z.object({
  path: z.string(),
  baseBranch: z.string(),
  baseSha: z.string(),
});
export type Repo = z.infer<typeof RepoSchema>;

/** `queued` builds wait their turn in the build queue; `off_queue` builds start at once. */
export const BuildExecutionSchema = z.enum(["queued", "off_queue"]);
export type BuildExecution = z.infer<typeof BuildExecutionSchema>;

/**
 * A thread's status. The server derives it; the client never computes it, and only maps `kind`
 * to a label and colour.
 */
export const ThreadStatusSchema = z.discriminatedUnion("kind", [
  /** Archived. Hidden by default. */
  z.object({ kind: z.literal("archived") }),
  z.object({ kind: z.literal("dropped") }),
  z.object({ kind: z.literal("done") }),
  /** The completion summary runs. Shown as `Completing…`. */
  z.object({ kind: z.literal("completing") }),
  /** The node's checks run after it finished. */
  z.object({ kind: z.literal("checking") }),
  /** The checks wait in the check queue since `since` (epoch ms). */
  z.object({ kind: z.literal("checks_queued"), since: z.int().min(0) }),
  /** The run waits on an answer from another node in the tree. */
  z.object({
    kind: z.literal("waiting_on_node"),
    nodeId: z.string().min(1),
    title: z.string().min(1),
  }),
  /** The run waits on its parent. `handedOverFrom`: the node the question went to first. */
  z.object({
    kind: z.literal("waiting_on_parent"),
    handedOverFrom: z.string().min(1).optional(),
  }),
  /** Build mode and a run is active. */
  z.object({ kind: z.literal("building") }),
  /** Discuss mode and a run is active. */
  z.object({ kind: z.literal("discussing") }),
  /** A Split with AI runs for this thread. */
  z.object({ kind: z.literal("splitting") }),
  /** A feature root's HEAD whose branch is merged into base. */
  z.object({ kind: z.literal("merged") }),
  /** In the build queue. `position` is 1-based (`Queued #n`). */
  z.object({ kind: z.literal("queued"), position: z.int().min(1) }),
  z.object({ kind: z.literal("failed"), reason: z.string() }),
  /** It reported that it cannot go on. Its parent acts next, and what waits for it keeps waiting. */
  z.object({ kind: z.literal("blocked") }),
  /** Its turn ended, and a shell command it started still runs. */
  z.object({ kind: z.literal("waiting_on_command") }),
  /** Has an open fork group (`Waiting n/m`): `settled` of `total` branches settled. */
  z
    .object({ kind: z.literal("waiting"), settled: z.int().min(0), total: z.int().min(1) })
    .refine((s) => s.settled <= s.total, { message: "settled must not exceed total" }),
  /** At least one dependency is not Done. */
  z.object({ kind: z.literal("waiting_on_sibling") }),
  /** A dependency got new commits after this worktree started. Offers Update. */
  z.object({ kind: z.literal("behind_dep") }),
  /** Draft with all dependencies Done. */
  z.object({ kind: z.literal("ready") }),
  /** The user must act; `cause` says why. */
  z.object({
    kind: z.literal("needs_you"),
    cause: z.enum([
      "ask_user",
      "approval",
      "turn_finished",
      "merge_conflict",
      "looping",
      "reopen_cap",
      "edit_blocked",
    ]),
  }),
  /** Active, idle, and not `needs_you`. */
  z.object({ kind: z.literal("idle") }),
]);
export type ThreadStatus = z.infer<typeof ThreadStatusSchema>;
export type ThreadStatusKind = ThreadStatus["kind"];
