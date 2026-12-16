import { z } from "zod";
import { DecisionCardSchema } from "../cards/cards";
import { ForkGroupViewSchema } from "../cards/fork-group";
import { KeySchema, ThreadIdSchema, TreeIdSchema } from "../keys";
import { ThreadNeedsYouMessageSchema } from "../needs-you/needs-you";
import { PlanViewSchema } from "../plans/plan-view";
import { ProjectNeedsYouSchema } from "../projects/project";
import { TaskIdSchema, TaskRowSchema } from "../tasks/task";
import { ThreadHeaderSchema } from "../threads/thread-header";
import { TreeEdgeSchema, TreeNodeSchema, TreeSummarySchema } from "../tree/tree";
import { ComposerStateSchema } from "../transcript/composer";
import { TranscriptRowSchema } from "../transcript/transcript-rows";
import { NextRowSchema } from "./next-rows";

// ---- close codes ----

/**
 * Socket close codes the web reacts to.
 * - `unauthorized` (4401) and `forbiddenOrigin` (4403): do not reconnect; show the pair screen.
 * - `messageTooBig` (1009): a client bug (frames are small); report it, do not reconnect in a loop.
 * - `slowConsumer` (4429), `goingAway` (1001), and a network drop (1006): reconnect with backoff
 *   and resubscribe; a thread resumes with `fromKey`.
 */
export const WS_CLOSE = {
  /** The session expired or was revoked while the socket was open. */
  unauthorized: 4401,
  /** `Origin` did not match the served origin. */
  forbiddenOrigin: 4403,
  /** The client read too slowly: its send buffer passed the server's limit. */
  slowConsumer: 4429,
  /** The server is shutting down (RFC 6455 "going away"). */
  goingAway: 1001,
  /** A client frame exceeded the server's max payload (RFC 6455). */
  messageTooBig: 1009,
} as const;

// ---- client → server ----

/** One thread. `fromKey` is the client's newest saved row, sent on reconnect (resume). */
export const ThreadTopicSchema = z.object({
  topic: z.literal("thread"),
  id: ThreadIdSchema,
  fromKey: KeySchema.optional(),
});
export type ThreadTopic = z.infer<typeof ThreadTopicSchema>;

/** No `rootId`: every root of `projectId`, or every root when both are absent. */
export const GraphTopicSchema = z.object({
  topic: z.literal("graph"),
  rootId: TreeIdSchema.optional(),
  projectId: z.string().min(1).optional(),
});
export type GraphTopic = z.infer<typeof GraphTopicSchema>;

export const ProjectsTopicSchema = z.object({ topic: z.literal("projects") });
export type ProjectsTopic = z.infer<typeof ProjectsTopicSchema>;

export const TasksTopicSchema = z.object({
  topic: z.literal("tasks"),
  projectId: z.string().min(1),
});
export type TasksTopic = z.infer<typeof TasksTopicSchema>;

export const SyncTopicSchema = z.discriminatedUnion("topic", [
  ThreadTopicSchema,
  GraphTopicSchema,
  ProjectsTopicSchema,
  TasksTopicSchema,
]);
export type SyncTopic = z.infer<typeof SyncTopicSchema>;

export const SubscribeMessageSchema = z.object({
  type: z.literal("subscribe"),
  subscription: SyncTopicSchema,
});
export type SubscribeMessage = z.infer<typeof SubscribeMessageSchema>;

export const UnsubscribeMessageSchema = z.object({
  type: z.literal("unsubscribe"),
  subscription: SyncTopicSchema,
});
export type UnsubscribeMessage = z.infer<typeof UnsubscribeMessageSchema>;

export const ClientMessageSchema = z.discriminatedUnion("type", [
  SubscribeMessageSchema,
  UnsubscribeMessageSchema,
]);
export type ClientMessage = z.infer<typeof ClientMessageSchema>;

// ---- server → client: thread topic ----

/** The first answer to a thread subscription (and to a resume): everything the chat shows. */
export const ThreadSnapshotMessageSchema = z.object({
  type: z.literal("thread.snapshot"),
  id: ThreadIdSchema,
  header: ThreadHeaderSchema,
  composer: ComposerStateSchema,
  rows: z.array(TranscriptRowSchema),
  /** True when older rows exist; the first row is then an `earlier` row. */
  more: z.boolean(),
  cards: z.array(DecisionCardSchema),
  forks: z.array(ForkGroupViewSchema),
  plans: z.array(PlanViewSchema),
});
export type ThreadSnapshotMessage = z.infer<typeof ThreadSnapshotMessageSchema>;

/** Rows to insert or replace by `key`, and keys to delete. The web sorts by `seq`. */
export const ThreadRowsMessageSchema = z.object({
  type: z.literal("thread.rows"),
  id: ThreadIdSchema,
  upsert: z.array(TranscriptRowSchema),
  remove: z.array(KeySchema),
});
export type ThreadRowsMessage = z.infer<typeof ThreadRowsMessageSchema>;

/**
 * Live text appended to one part of one row, off the row upsert so only that part re-renders.
 * Only text streams: a text part streams into its `markdown`, a thinking part into its `text`. A
 * tool call's `argsSummary` changes only by row upsert.
 *
 * Stream protocol:
 * (a) A part is upserted into the row before any stream message for it; the store drops a delta
 *     for a missing part.
 * (b) Every upsert and snapshot carries all text so far, so it clears the streamed overlay.
 * (c) The server coalesces deltas per row and part for about 50 ms and flushes them before any
 *     upsert of that row.
 * (d) The live row stays until its saved row exists; then one `thread.rows` removes the live key
 *     and upserts the assistant row.
 */
export const ThreadStreamMessageSchema = z.object({
  type: z.literal("thread.stream"),
  id: ThreadIdSchema,
  key: KeySchema,
  /** Index into the row's `parts`. */
  part: z.number().int().min(0),
  append: z.string(),
});
export type ThreadStreamMessage = z.infer<typeof ThreadStreamMessageSchema>;

/** Output of a running tool (Q17). */
export const ThreadToolOutputMessageSchema = z.object({
  type: z.literal("thread.toolOutput"),
  id: ThreadIdSchema,
  callId: z.string().min(1),
  append: z.string(),
  /** True: `append` is the whole output so far, not a continuation. */
  replace: z.boolean(),
  droppedLines: z.number().int().min(0),
});
export type ThreadToolOutputMessage = z.infer<typeof ThreadToolOutputMessageSchema>;

export const ThreadHeaderMessageSchema = z.object({
  type: z.literal("thread.header"),
  id: ThreadIdSchema,
  header: ThreadHeaderSchema,
});
export type ThreadHeaderMessage = z.infer<typeof ThreadHeaderMessageSchema>;

export const ThreadComposerMessageSchema = z.object({
  type: z.literal("thread.composer"),
  id: ThreadIdSchema,
  composer: ComposerStateSchema,
});
export type ThreadComposerMessage = z.infer<typeof ThreadComposerMessageSchema>;

export const ThreadCardsMessageSchema = z.object({
  type: z.literal("thread.cards"),
  id: ThreadIdSchema,
  upsert: z.array(DecisionCardSchema),
  remove: z.array(KeySchema),
});
export type ThreadCardsMessage = z.infer<typeof ThreadCardsMessageSchema>;

/** Replaces the thread's fork groups. */
export const ThreadForksMessageSchema = z.object({
  type: z.literal("thread.forks"),
  id: ThreadIdSchema,
  groups: z.array(ForkGroupViewSchema),
});
export type ThreadForksMessage = z.infer<typeof ThreadForksMessageSchema>;

/** Replaces the thread's plans. */
export const ThreadPlansMessageSchema = z.object({
  type: z.literal("thread.plans"),
  id: ThreadIdSchema,
  plans: z.array(PlanViewSchema),
});
export type ThreadPlansMessage = z.infer<typeof ThreadPlansMessageSchema>;

// ---- server → client: graph topic ----

/** `reset: true` replaces everything; the first patch after subscribe is a reset. */
export const TreePatchMessageSchema = z.object({
  type: z.literal("tree.patch"),
  rootId: TreeIdSchema.optional(),
  reset: z.boolean(),
  upsertNodes: z.array(TreeNodeSchema),
  removeNodeIds: z.array(ThreadIdSchema),
  upsertEdges: z.array(TreeEdgeSchema),
  removeEdgeIds: z.array(z.string().min(1)),
});
export type TreePatchMessage = z.infer<typeof TreePatchMessageSchema>;

export const TreesPatchMessageSchema = z.object({
  type: z.literal("trees.patch"),
  reset: z.boolean(),
  upsert: z.array(TreeSummarySchema),
  remove: z.array(TreeIdSchema),
});
export type TreesPatchMessage = z.infer<typeof TreesPatchMessageSchema>;

/** Replaces the Your-turn rows. */
export const NextRowsMessageSchema = z.object({
  type: z.literal("next.rows"),
  rootId: TreeIdSchema.optional(),
  rows: z.array(NextRowSchema),
});
export type NextRowsMessage = z.infer<typeof NextRowsMessageSchema>;

// ---- server → client: projects and tasks topics (unchanged) ----

export const ProjectsNeedsYouMessageSchema = z.object({
  type: z.literal("projects.needsYou"),
  projects: z.array(ProjectNeedsYouSchema),
});
export type ProjectsNeedsYouMessage = z.infer<typeof ProjectsNeedsYouMessageSchema>;

export const TasksPatchMessageSchema = z.object({
  type: z.literal("tasks.patch"),
  projectId: z.string().min(1),
  reset: z.boolean(),
  upsert: z.array(TaskRowSchema),
  removeIds: z.array(TaskIdSchema),
});
export type TasksPatchMessage = z.infer<typeof TasksPatchMessageSchema>;

/** A protocol or subscription error. Auth failures close the socket instead. */
export const ServerErrorMessageSchema = z.object({
  type: z.literal("error"),
  code: z.enum(["bad_message", "unknown_topic", "not_found", "internal"]),
  message: z.string(),
  subscription: SyncTopicSchema.optional(),
});
export type ServerErrorMessage = z.infer<typeof ServerErrorMessageSchema>;

export const ServerMessageSchema = z.discriminatedUnion("type", [
  ThreadSnapshotMessageSchema,
  ThreadRowsMessageSchema,
  ThreadStreamMessageSchema,
  ThreadToolOutputMessageSchema,
  ThreadHeaderMessageSchema,
  ThreadComposerMessageSchema,
  ThreadCardsMessageSchema,
  ThreadForksMessageSchema,
  ThreadPlansMessageSchema,
  ThreadNeedsYouMessageSchema,
  TreePatchMessageSchema,
  TreesPatchMessageSchema,
  NextRowsMessageSchema,
  ProjectsNeedsYouMessageSchema,
  TasksPatchMessageSchema,
  ServerErrorMessageSchema,
]);
export type ServerMessage = z.infer<typeof ServerMessageSchema>;
