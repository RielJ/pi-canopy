import { z } from "zod";
import { KeySchema, ThreadIdSchema } from "../keys";
import { ThreadKindSchema, ThreadStatusSchema } from "../threads/thread-fields";
import { ThreadRefSchema } from "../threads/thread-summary";

/** Fork group state. */
export const ForkGroupStateSchema = z.enum(["open", "settled", "cancelled"]);
export type ForkGroupState = z.infer<typeof ForkGroupStateSchema>;

/**
 * A branch's completion turn, on the fork branch row and the chat-list row. Absent when no
 * completion turn is running or failed.
 * - `running`: the summary runs in the background (the status is `completing`).
 * - `failed`: the turn ended without a summary. The row offers Retry, which is
 *   `POST /threads/:id/complete` with a new `requestId`; it clears the failure.
 */
export const CompletionViewSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("running") }),
  z.object({ state: z.literal("failed"), error: z.string() }),
]);
export type CompletionView = z.infer<typeof CompletionViewSchema>;

/**
 * The latest Split with AI request on a fork group. Absent when none ran, or once the latest one
 * succeeded (its drafts are the group's branches).
 * - `running`: the splitter works in the background; the card shows "Splitting…".
 * - `failed`: the card shows `error` and Retry, which is `POST /threads/:id/split` again with a new
 *   `requestId`. `requestId` is the failed request's.
 */
export const SplitViewSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("running") }),
  z.object({ state: z.literal("failed"), error: z.string(), requestId: z.string().min(1) }),
]);
export type SplitView = z.infer<typeof SplitViewSchema>;

/** One branch row of a transcript group card. */
export const ForkBranchViewSchema = z.object({
  id: ThreadIdSchema,
  title: z.string(),
  /** Branches are forks or side quests, never heads. */
  kind: ThreadKindSchema.exclude(["head"]),
  /** Derived by the server; the row's status chip. */
  status: ThreadStatusSchema,
  /**
   * Whether the row shows an enabled Complete button: true when `POST /threads/:id/complete` would
   * start a completion turn now. The server decides; the client only renders it.
   */
  canComplete: z.boolean(),
  /** The branch's completion turn; absent when none is running or failed. */
  completion: CompletionViewSchema.optional(),
  /** The branch's summary, once it is Done (the row's collapsed Summary). */
  summary: z.string().optional(),
  /** Whether the row shows Reopen: true when `POST /threads/:id/reopen` would reopen it. */
  canReopen: z.boolean(),
  /** Whether the parent pulled this branch's summary into its transcript. */
  pulled: z.boolean(),
  /** The branch's dependencies with their titles, in order: "Waits on: A, B". */
  waitsOn: z.array(ThreadRefSchema),
  /** The fresh branch that replaced this dropped branch after its rebase conflicted. */
  replacedBy: ThreadRefSchema.optional(),
});
export type ForkBranchView = z.infer<typeof ForkBranchViewSchema>;

/**
 * A fork group as the parent transcript renders it: the card sits at the row `anchorKey`, shows
 * "Fork · settled/total settled", a `state` chip, and one row per branch in group order. Add branch
 * and Cancel fork apply while `state` is `open`.
 */
export const ForkGroupViewSchema = z
  .object({
    id: z.string().min(1),
    anchorKey: KeySchema,
    state: ForkGroupStateSchema,
    settled: z.number().int().min(0),
    /** Equals `branches.length`. */
    total: z.number().int().min(0),
    branches: z.array(ForkBranchViewSchema),
    split: SplitViewSchema.optional(),
  })
  .refine((g) => g.total === g.branches.length, {
    message: "total must equal the number of branches",
    path: ["total"],
  })
  .refine((g) => g.settled <= g.total, {
    message: "settled must not exceed total",
    path: ["settled"],
  });
export type ForkGroupView = z.infer<typeof ForkGroupViewSchema>;
