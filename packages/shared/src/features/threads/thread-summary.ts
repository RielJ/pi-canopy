import { z } from "zod";
import { ShortIdSchema, TagSchema, ThreadIdSchema, TreeIdSchema, TsSchema } from "../keys";
import {
  CloseOutcomeSchema,
  ThreadKindSchema,
  ThreadLifecycleSchema,
  ThreadModeSchema,
  ThreadStatusSchema,
} from "./thread-fields";

/**
 * `asleep`: no process holds the thread's session; its history can be read, and the next message
 * wakes it. `waking`: a message is on its way to it and its process starts.
 */
export const SessionSleepStateSchema = z.enum(["asleep", "waking"]);
export type SessionSleepState = z.infer<typeof SessionSleepStateSchema>;

/** How long a thread has worked: idle time and time it waited for someone or something is left out. */
export const WorkTimeSchema = z.object({
  /** Up to `since`, or in all when it does not work now. */
  ms: z.number().int().nonnegative(),
  /** It works now, since this time. */
  since: TsSchema.optional(),
});
export type WorkTime = z.infer<typeof WorkTimeSchema>;

/** One thread anywhere in a list. The base of `ChatRow`, `TreeNode` and `ThreadHeader`. */
export const ThreadSummarySchema = z.object({
  id: ThreadIdSchema,
  shortId: ShortIdSchema,
  /** The node's number in its tree: the HEAD is 1. Absent on a chat that is in no tree. */
  number: z.number().int().positive().optional(),
  /** The node's ID in its tree, such as `3A.4A`. Absent on a chat that is in no tree. */
  nodeLabel: z.string().optional(),
  rootId: TreeIdSchema,
  parentId: ThreadIdSchema.nullable(),
  /** The node with the same lead that it comes after. Absent when its line goes to its lead. */
  afterId: ThreadIdSchema.optional(),
  /** It did not have to wait for the node it comes after. Absent when it does. */
  startedEarly: z.literal(true).optional(),
  kind: ThreadKindSchema,
  title: z.string(),
  mode: ThreadModeSchema,
  lifecycle: ThreadLifecycleSchema,
  /** Derived by the server; the client never computes it. */
  status: ThreadStatusSchema,
  /** Beside the status: a chat that sleeps can still be your turn. Absent while it is awake. */
  sleep: SessionSleepStateSchema.optional(),
  archived: z.boolean(),
  lastActivityAt: TsSchema,
  /** Absent until it has worked. */
  work: WorkTimeSchema.optional(),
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
