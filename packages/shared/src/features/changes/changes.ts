import { z } from "zod";
import { ThreadIdSchema } from "../keys";
import { ReviewViewSchema } from "../review/review";
import { ThreadStatusSchema } from "../threads/thread-fields";

/** A commit as the scope control names it: a short sha. */
const CommitSchema = z.string().regex(/^[0-9a-f]{7,40}$/);

const TurnNumberSchema = z.coerce.number().int().positive();

/**
 * What the Changes view narrows to (pi-kit RV-1): everything the node changed across its turns
 * (`all`, the default), one turn, or one commit.
 */
export const ChangesScopeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("all") }),
  z.object({ kind: z.literal("turn"), turn: z.number().int().positive() }),
  z.object({ kind: z.literal("commit"), commit: CommitSchema }),
]);
export type ChangesScope = z.infer<typeof ChangesScopeSchema>;

/** `?turn=&commit=`: at most one. Neither: cumulative. */
export const ChangesQuerySchema = z
  .object({ turn: TurnNumberSchema.optional(), commit: CommitSchema.optional() })
  .refine((q) => q.turn === undefined || q.commit === undefined, {
    message: "narrow to a turn or a commit, not both",
  });
export type ChangesQuery = z.infer<typeof ChangesQuerySchema>;

/** `?node=&turn=` on a HEAD: one node of the subtree, and turn N of each node shown. */
export const TreeChangesQuerySchema = z.object({
  node: ThreadIdSchema.optional(),
  turn: TurnNumberSchema.optional(),
});
export type TreeChangesQuery = z.infer<typeof TreeChangesQuerySchema>;

/** One diff line. `remove` lines exist on the old side only, `add` lines on the new side only. */
export const DiffLineSchema = z.object({
  kind: z.enum(["context", "add", "remove"]),
  text: z.string(),
  /**
   * Narrowed to an earlier turn: the later turn that changed or removed this line. A comment on it
   * is marked outdated (RV-4b).
   */
  changedInTurn: z.number().int().positive().optional(),
});
export type DiffLine = z.infer<typeof DiffLineSchema>;

/** One hunk. Line numbers count from `oldStart` and `newStart`, as in a unified diff. */
export const DiffHunkSchema = z.object({
  /** The turn whose snapshots produced the hunk. */
  turn: z.number().int().positive(),
  /** The commit the change is in; null while uncommitted. */
  commit: CommitSchema.nullable(),
  oldStart: z.number().int().min(0),
  newStart: z.number().int().min(0),
  lines: z.array(DiffLineSchema).min(1),
});
export type DiffHunk = z.infer<typeof DiffHunkSchema>;

export const FileChangeSchema = z.object({
  path: z.string().min(1),
  change: z.enum(["added", "modified", "deleted"]),
  hunks: z.array(DiffHunkSchema),
});
export type FileChange = z.infer<typeof FileChangeSchema>;

/**
 * A turn in the scope control. `partly`: the "before" snapshot was late (SN-4), so the turn shows
 * "partly recorded". `not`: no snapshot, so the turn shows each file as it ended.
 */
export const ChangesTurnSchema = z.object({
  turn: z.number().int().positive(),
  recorded: z.enum(["full", "partly", "not"]),
});
export type ChangesTurn = z.infer<typeof ChangesTurnSchema>;

/** What one node changed, read from snapshots, not the live branch (RV-3). */
export const NodeChangesSchema = z.object({
  /** Every turn and commit the scope control offers, whatever the current scope. */
  turns: z.array(ChangesTurnSchema),
  commits: z.array(CommitSchema),
  /** In the current scope. */
  files: z.array(FileChangeSchema),
});
export type NodeChanges = z.infer<typeof NodeChangesSchema>;

/** `GET /threads/:id/changes`. */
export const ChangesResponseSchema = NodeChangesSchema.extend({ scope: ChangesScopeSchema });
export type ChangesResponse = z.infer<typeof ChangesResponseSchema>;

/** One node of a HEAD's subtree in the grouped view (RV-2). */
export const TreeChangesNodeSchema = NodeChangesSchema.extend({
  threadId: ThreadIdSchema,
  number: z.number().int().positive().optional(),
  /** Its ID in its tree, such as `3A.4A`. */
  nodeLabel: z.string().optional(),
  title: z.string(),
  modelShortName: z.string().nullable(),
  status: ThreadStatusSchema,
  /** The sub-head it groups under; null directly under the viewed HEAD. */
  subHeadId: ThreadIdSchema.nullable(),
});
export type TreeChangesNode = z.infer<typeof TreeChangesNodeSchema>;

/** `GET /threads/:id/changes/tree`. */
export const TreeChangesResponseSchema = z.object({
  /** Tree order. Sub-heads appear even when they changed nothing, so their group has a title. */
  nodes: z.array(TreeChangesNodeSchema),
  /** The feature root's review gate; null on a tree that cannot graft (comment-only, RS-1). */
  review: ReviewViewSchema.nullable(),
});
export type TreeChangesResponse = z.infer<typeof TreeChangesResponseSchema>;
