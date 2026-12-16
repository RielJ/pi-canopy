import { z } from "zod";
import { ShortIdSchema } from "../../threads/short-id";
import { TagSchema } from "../../threads/tags";
import {
  ThreadKindSchema,
  ThreadLifecycleSchema,
  ThreadModeSchema,
} from "../../threads/thread-fields";
import { ThreadStatusSchema } from "../../threads/thread-status";
import { CloseOutcomeSchema } from "../../threads/thread-doc";
import { ThreadIdSchema, TreeIdSchema, TsSchema } from "../keys";

/** One thread anywhere in a list. The base of `ChatRow`, `TreeNode` and `ThreadHeader`. */
export const ThreadSummarySchema = z.object({
  id: ThreadIdSchema,
  shortId: ShortIdSchema,
  rootId: TreeIdSchema,
  parentId: ThreadIdSchema.nullable(),
  kind: ThreadKindSchema,
  title: z.string(),
  mode: ThreadModeSchema,
  lifecycle: ThreadLifecycleSchema,
  /** Derived by the server; the client never computes it. */
  status: ThreadStatusSchema,
  archived: z.boolean(),
  lastActivityAt: TsSchema,
  tags: z.array(TagSchema),
});
export type ThreadSummary = z.infer<typeof ThreadSummarySchema>;

/** A closed tree, on every row in it. Absent while the tree is open. */
export const ClosedTreeViewSchema = z.object({
  /** The closed root HEAD. */
  rootId: TreeIdSchema,
  outcome: CloseOutcomeSchema,
  reason: z.string().nullable(),
  at: TsSchema,
});
export type ClosedTreeView = z.infer<typeof ClosedTreeViewSchema>;

/** A thread named by id, with its title for display. */
export const ThreadRefSchema = z.object({ id: ThreadIdSchema, title: z.string() });
export type ThreadRef = z.infer<typeof ThreadRefSchema>;

/** The nearest archived ancestor of a thread that is not archived itself. */
export const ArchivedAncestorSchema = ThreadRefSchema;
export type ArchivedAncestor = z.infer<typeof ArchivedAncestorSchema>;

/** A node's place in a chain of Build nodes sharing one worktree, counted from 1. */
export const ChainViewSchema = z.object({
  step: z.number().int().positive(),
  of: z.number().int().min(2),
  /** The first earlier node that is not Done yet. */
  after: ThreadRefSchema.optional(),
});
export type ChainView = z.infer<typeof ChainViewSchema>;
