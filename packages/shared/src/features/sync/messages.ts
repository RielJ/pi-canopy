import { z } from "zod";
import {
  ForkGroupViewSchema,
  GraphEdgeSchema,
  GraphNodeSchema,
  NextRowSchema,
  PlanViewSchema,
} from "../api/views";
import { ProjectNeedsYouSchema } from "../projects/project";
import { TaskIdSchema, TaskRowSchema } from "../tasks/task";

/**
 * WebSocket contracts on `/ws` (spec §5.5, §8). Frames are JSON text. Auth happens on the
 * upgrade: the server checks `Origin` against better-auth's trusted origins, then the session
 * cookie, and refuses the upgrade otherwise (AC-8). No token is sent in frames or the URL.
 */

// ---- client → server ----

/**
 * Graph topic. No `rootId` means every root of `projectId`, or every root when both are absent
 * (loop factory FR-P4; `projectId` absent is the pre-LF behaviour).
 */
export const GraphTopicSchema = z.object({
  topic: z.literal("graph"),
  rootId: z.string().min(1).optional(),
  projectId: z.string().min(1).optional(),
});
export type GraphTopic = z.infer<typeof GraphTopicSchema>;

/**
 * Thread topic. `from` is a Durable `EntryId`: the window starts there, such as right after the
 * newest entry the client has (`ConversationTranscript.resume`). Omitted means the newest window.
 */
export const ThreadTopicSchema = z.object({
  topic: z.literal("thread"),
  id: z.string().min(1),
  from: z.string().min(1).optional(),
});
export type ThreadTopic = z.infer<typeof ThreadTopicSchema>;

/**
 * Projects topic (loop factory FR-P5): the switcher's per-project `needsYou` dots. One per client.
 */
export const ProjectsTopicSchema = z.object({ topic: z.literal("projects") });
export type ProjectsTopic = z.infer<typeof ProjectsTopicSchema>;

/** Tasks topic (tracker spec FR-R11): every task of `projectId`, for the Tracker and task sheet. */
export const TasksTopicSchema = z.object({
  topic: z.literal("tasks"),
  projectId: z.string().min(1),
});
export type TasksTopic = z.infer<typeof TasksTopicSchema>;

export const SyncTopicSchema = z.discriminatedUnion("topic", [
  GraphTopicSchema,
  ThreadTopicSchema,
  ProjectsTopicSchema,
  TasksTopicSchema,
]);
export type SyncTopic = z.infer<typeof SyncTopicSchema>;

export const SubscribeMessageSchema = z.object({
  type: z.literal("subscribe"),
  subscription: SyncTopicSchema,
});
export type SubscribeMessage = z.infer<typeof SubscribeMessageSchema>;

/** Ends a subscription. `from` is ignored for matching: one thread topic per id. */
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

// ---- server → client ----

/**
 * Graph changes with derived status. Upserts replace whole nodes or edges by id. A first
 * `graph.patch` after `subscribe` carries the full graph with `reset: true`.
 */
export const GraphPatchMessageSchema = z.object({
  type: z.literal("graph.patch"),
  rootId: z.string().min(1).optional(),
  reset: z.boolean(),
  upsertNodes: z.array(GraphNodeSchema),
  removeNodeIds: z.array(z.string()),
  upsertEdges: z.array(GraphEdgeSchema),
  removeEdgeIds: z.array(z.string()),
});
export type GraphPatchMessage = z.infer<typeof GraphPatchMessageSchema>;

/**
 * A full Durable `watch()` value for one thread's conversation view.
 * `value` is Durable's `ConversationView`, relayed unchanged; the client feeds it to
 * `ConversationTranscript.merge`. Typed `unknown` here so shared does not depend on pi-durable.
 */
export const ThreadValueMessageSchema = z.object({
  type: z.literal("thread.value"),
  id: z.string().min(1),
  value: z.unknown(),
});
export type ThreadValueMessage = z.infer<typeof ThreadValueMessageSchema>;

/**
 * Chord ops that advance the last `thread.value`, relayed unchanged from Durable's `WatchCall`.
 * Typed `unknown` for the same reason as `thread.value`.
 */
export const ThreadOpsMessageSchema = z.object({
  type: z.literal("thread.ops"),
  id: z.string().min(1),
  ops: z.unknown(),
});
export type ThreadOpsMessage = z.infer<typeof ThreadOpsMessageSchema>;

/**
 * The fork groups of thread `id` for its transcript group cards (FR-8) and composer banner (FR-10,
 * `composerBanner`). Sent on the `thread` topic: once after the subscribe's first `thread.value`,
 * then again on every change to a group or to any of its branch rows (title, status,
 * `canComplete`). Each message replaces the whole list; groups are in creation order. An empty
 * `groups` array means the thread has no fork groups; the field is never omitted.
 */
export const ThreadForksMessageSchema = z.object({
  type: z.literal("thread.forks"),
  id: z.string().min(1),
  groups: z.array(ForkGroupViewSchema),
});
export type ThreadForksMessage = z.infer<typeof ThreadForksMessageSchema>;

/**
 * The plans of thread `id` for its plan cards (W12.2–3). Sent on the `thread` topic like
 * `thread.forks`: once after the subscribe's first `thread.value`, then on every change to one of
 * its plans (created, edited, discarded, restored, launched) or to a launched branch's status.
 * Each message replaces the whole list, in creation order; an empty `plans` array means none.
 */
export const ThreadPlansMessageSchema = z.object({
  type: z.literal("thread.plans"),
  id: z.string().min(1),
  plans: z.array(PlanViewSchema),
});
export type ThreadPlansMessage = z.infer<typeof ThreadPlansMessageSchema>;

/**
 * The Next rows (W11.2) for the graph subscription's scope (`rootId`, or every root). Sent on the
 * `graph` topic: once right after the first `graph.patch` (`reset: true`), then whenever the rows
 * change (a status change, a pending plan created, discarded, restored or launched, `autoStart`
 * set or cleared). Each message replaces the whole list, sorted as `sortNextRows`. The nav badge
 * is `rows.length`.
 */
export const NextRowsMessageSchema = z.object({
  type: z.literal("next.rows"),
  rootId: z.string().min(1).optional(),
  rows: z.array(NextRowSchema),
});
export type NextRowsMessage = z.infer<typeof NextRowsMessageSchema>;

/**
 * The `needsYou` count of every project without `removedAt` (FR-P5). Sent on the `projects` topic:
 * once after subscribe, then whenever a count changes. Each message replaces the whole list; a
 * project with no entry has a count of 0.
 */
export const ProjectsNeedsYouMessageSchema = z.object({
  type: z.literal("projects.needsYou"),
  projects: z.array(ProjectNeedsYouSchema),
});
export type ProjectsNeedsYouMessage = z.infer<typeof ProjectsNeedsYouMessageSchema>;

/**
 * Task changes for one project (FR-R11). The first after `subscribe` has `reset: true` and every
 * task. Later ones upsert whole rows by id; a change to one task's `closed` also resends the rows
 * whose derived `state` or `unblocks` it changed.
 */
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
  /** The subscription the error is about, when there is one. */
  subscription: SyncTopicSchema.optional(),
});
export type ServerErrorMessage = z.infer<typeof ServerErrorMessageSchema>;

export const ServerMessageSchema = z.discriminatedUnion("type", [
  GraphPatchMessageSchema,
  ThreadValueMessageSchema,
  ThreadOpsMessageSchema,
  ThreadForksMessageSchema,
  ThreadPlansMessageSchema,
  NextRowsMessageSchema,
  ProjectsNeedsYouMessageSchema,
  TasksPatchMessageSchema,
  ServerErrorMessageSchema,
]);
export type ServerMessage = z.infer<typeof ServerMessageSchema>;

/**
 * WebSocket close codes the server uses (4000–4999 is the application range; 1001 and 1009 are
 * RFC 6455 codes).
 *
 * What the client does on each:
 * - `slowConsumer` (4429), `goingAway` (1001), and a network drop (no close frame, 1006):
 *   reconnect with backoff, then resubscribe each thread topic with `from` set to its
 *   `ConversationTranscript.resume`, so only what was missed arrives (FR-29).
 * - `unauthorized` (4401) and `forbiddenOrigin` (4403): do not reconnect; show the pair screen.
 * - `messageTooBig` (1009): a client bug (frames are small); report it, do not reconnect in a loop.
 */
export const WS_CLOSE = {
  /** The session expired or was revoked while the socket was open. */
  unauthorized: 4401,
  /** `Origin` did not match the served origin (§8). */
  forbiddenOrigin: 4403,
  /** The client read too slowly: its send buffer passed the server's limit. Reconnect and resume with `from`. */
  slowConsumer: 4429,
  /** The server is shutting down (RFC 6455 "going away"). Reconnect later. */
  goingAway: 1001,
  /** A client frame exceeded the server's max payload (RFC 6455; `ws` sends it on `maxPayload`). */
  messageTooBig: 1009,
} as const;
