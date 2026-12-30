import { z } from "zod";
import { ShortIdSchema, ThreadIdSchema, TreeIdSchema, TsSchema } from "../keys";

/** Next groups in display order. */
export const NEXT_GROUPS = [
  "needs-you",
  "failed",
  "behind-dep",
  "plan",
  "ready",
  "replaced",
] as const;
export const NextGroupSchema = z.enum(NEXT_GROUPS);
export type NextGroup = z.infer<typeof NextGroupSchema>;

/** A thread named on a Next row. */
const NextThreadRefSchema = z.object({
  id: ThreadIdSchema,
  shortId: ShortIdSchema,
  title: z.string(),
});

/** The thread a Next row is about (for `plan`, the thread whose agent proposed it). */
const NextRowBase = z.object({
  threadId: ThreadIdSchema,
  shortId: ShortIdSchema,
  /** Its number in its tree. */
  number: z.number().int().positive().optional(),
  /** Its ID in its tree, such as `3A.4A`. */
  nodeLabel: z.string().optional(),
  rootId: TreeIdSchema,
  title: z.string(),
  /** Rows sort oldest first by this within a group. */
  lastActivityAt: TsSchema,
  /** The row's meta line, written by the server. */
  meta: z.string(),
});

/**
 * One Next row, discriminated by `group`. `meta` per group:
 * - `needs-you`: first line of the last assistant message, or the recorded merge conflict.
 * - `failed`: the failure reason.
 * - `behind-dep`: the dependency that moved (also in `dependency`).
 * - `plan`: "Plan: N branches". The row opens the chat at the plan card (`toolCallId`).
 * - `ready`: the brief's first line, or "". The row has Start.
 * - `replaced`: a notice on a fresh branch that replaced the dropped waiter in `replaced`, because
 *   merging its blocker's fix conflicted. Listed until the fresh branch is Done.
 */
export const NextRowSchema = z.discriminatedUnion("group", [
  NextRowBase.extend({ group: z.literal("needs-you") }),
  NextRowBase.extend({ group: z.literal("failed") }),
  NextRowBase.extend({ group: z.literal("behind-dep"), dependency: NextThreadRefSchema }),
  NextRowBase.extend({
    group: z.literal("plan"),
    planId: z.string().min(1),
    toolCallId: z.string().min(1),
    branchCount: z.number().int().min(1),
  }),
  NextRowBase.extend({ group: z.literal("ready") }),
  NextRowBase.extend({ group: z.literal("replaced"), replaced: NextThreadRefSchema }),
]);
export type NextRow = z.infer<typeof NextRowSchema>;
