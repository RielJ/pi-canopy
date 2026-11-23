import { z } from "zod";
import {
  RepoSchema,
  THREAD_STATUS_PRECEDENCE,
  ThreadKindSchema,
  ThreadLifecycleSchema,
  ThreadModeSchema,
  ThreadStatusSchema,
  formatThreadStatus,
} from "../threads";

/** Status kinds keyed to counts. Missing keys mean 0. */
const StatusCountsSchema = z.partialRecord(z.enum(THREAD_STATUS_PRECEDENCE), z.int().min(0));

/** One root in `GET /roots` (W1, FR-1), with summary counts. */
export const RootSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  repo: RepoSchema,
  createdAt: z.number(),
  /** Newest entry time across the root's threads (epoch ms). */
  lastActivityAt: z.number(),
  /** Live (not deleted) threads in the root, the HEAD included. */
  threadCount: z.int().min(0),
  statusCounts: StatusCountsSchema,
});
export type RootSummary = z.infer<typeof RootSummarySchema>;

/** One row of the chat list, `GET /threads` (FR-33). Sorted by `lastActivityAt`, newest first. */
export const ChatListItemSchema = z.object({
  id: z.string(),
  rootId: z.string(),
  parentId: z.string().nullable(),
  kind: ThreadKindSchema,
  title: z.string(),
  mode: ThreadModeSchema,
  lifecycle: ThreadLifecycleSchema,
  archived: z.boolean(),
  /** User and assistant messages. */
  messageCount: z.int().min(0),
  status: ThreadStatusSchema,
  /** Newest entry time (epoch ms). */
  lastActivityAt: z.number(),
});
export type ChatListItem = z.infer<typeof ChatListItemSchema>;

/** FR-33 chips: `Branch` for non-roots, then the status chip text. */
export function chatListChips(item: Pick<ChatListItem, "kind" | "status">): string[] {
  const status = formatThreadStatus(item.status);
  return item.kind === "head" ? [status] : ["Branch", status];
}

/** A graph node with derived fields (FR-3, FR-13, FR-14). */
export const GraphNodeSchema = z.object({
  id: z.string(),
  rootId: z.string(),
  parentId: z.string().nullable(),
  forkGroupId: z.string().nullable(),
  kind: ThreadKindSchema,
  /** FR-3 card label: HEAD for heads, DRAFT with no user or assistant messages, else THREAD. */
  label: z.enum(["HEAD", "DRAFT", "THREAD"]),
  title: z.string(),
  mode: ThreadModeSchema,
  lifecycle: ThreadLifecycleSchema,
  archived: z.boolean(),
  status: ThreadStatusSchema,
  /** Short model name for the card footer; null when none is configured yet. */
  modelShortName: z.string().nullable(),
  /** FR-13. Shown only when > 0 and the thread is not Done. */
  unblocks: z.int().min(0),
  lastActivityAt: z.number(),
});
export type GraphNode = z.infer<typeof GraphNodeSchema>;

/** Graph edge: `parent` (solid, parent → child) or `dependency` (dashed, dependency → dependent). */
export const GraphEdgeSchema = z.object({
  id: z.string(),
  kind: z.enum(["parent", "dependency"]),
  source: z.string(),
  target: z.string(),
});
export type GraphEdge = z.infer<typeof GraphEdgeSchema>;

/** A model from auth.json credentials (§6.5). No credential data, ever (§8). */
export const ModelInfoSchema = z.object({
  provider: z.string(),
  id: z.string(),
  name: z.string(),
  shortName: z.string(),
  contextWindow: z.int().min(1),
  maxTokens: z.int().min(1),
  reasoning: z.boolean(),
});
export type ModelInfo = z.infer<typeof ModelInfoSchema>;

export const ModelRefSchema = z.object({ provider: z.string(), id: z.string() });
export type ModelRef = z.infer<typeof ModelRefSchema>;

/** Mirrors pi-ai's `ModelThinkingLevel` without importing pi-ai into shared. */
export const ThinkingLevelSchema = z.enum([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);
export type ThinkingLevel = z.infer<typeof ThinkingLevelSchema>;

/** §12.3 Needs-you mode, resolved global → root → thread. */
export const NeedsYouModeSchema = z.enum(["ask_user", "text"]);
export type NeedsYouMode = z.infer<typeof NeedsYouModeSchema>;
