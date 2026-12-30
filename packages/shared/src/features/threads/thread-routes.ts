import { z } from "zod";
import {
  AckResponseSchema,
  type ContractRoute,
  RequestOnlySchema,
  ThreadParamsSchema,
} from "../route";
import { KeySchema } from "../keys";
import { TranscriptRowSchema } from "../transcript/transcript-rows";
import { ChatRowSchema } from "./chat-list";
import { SessionCommandsResponseSchema } from "./commands/session-commands";
import { ThreadHeaderSchema } from "./thread-header";
import {
  DeleteThreadRequestSchema,
  ListChatsQuerySchema,
  MoveThreadRequestSchema,
  PatchThreadRequestSchema,
  TagRequestSchema,
} from "./thread-requests";

/** `GET /chats` (replaces `GET /threads` and `GET /tracker`). */
export const ListChatsResponseSchema = z.object({ chats: z.array(ChatRowSchema) });
export type ListChatsResponse = z.infer<typeof ListChatsResponseSchema>;

export const ThreadResponseSchema = z.object({ thread: ChatRowSchema });
export type ThreadResponse = z.infer<typeof ThreadResponseSchema>;

export const ThreadHeaderResponseSchema = z.object({ header: ThreadHeaderSchema });
export type ThreadHeaderResponse = z.infer<typeof ThreadHeaderResponseSchema>;

/** Largest page of `GET /threads/:id/rows`. */
export const ROWS_LIMIT_MAX = 200;
export const ROWS_LIMIT_DEFAULT = 50;

/** `GET /threads/:id/rows?before=<Key>&limit=`: older rows, newest first page by `before`. */
export const ListRowsQuerySchema = z.object({
  /** The key of the `earlier` row (or the oldest loaded row). Absent: the newest page. */
  before: KeySchema.optional(),
  limit: z.coerce.number().int().min(1).max(ROWS_LIMIT_MAX).default(ROWS_LIMIT_DEFAULT),
});
export type ListRowsQuery = z.infer<typeof ListRowsQuerySchema>;
export const ListRowsResponseSchema = z.object({
  /** Ascending by `seq`. */
  rows: z.array(TranscriptRowSchema),
  more: z.boolean(),
});
export type ListRowsResponse = z.infer<typeof ListRowsResponseSchema>;

/** The chat list and one thread's header, rows, tags and lifecycle. */
export const threadRoutes = {
  listChats: {
    method: "GET",
    path: "/chats",
    query: ListChatsQuerySchema,
    response: ListChatsResponseSchema,
  },
  threadHeader: {
    method: "GET",
    path: "/threads/:id/header",
    params: ThreadParamsSchema,
    response: ThreadHeaderResponseSchema,
  },
  /** For `/` in the composer. Empty for a node that has not started. Wakes a sleeping session. */
  threadCommands: {
    method: "GET",
    path: "/threads/:id/commands",
    params: ThreadParamsSchema,
    response: SessionCommandsResponseSchema,
  },
  /** Older transcript rows (Q11): the live view arrives on the thread topic. */
  listRows: {
    method: "GET",
    path: "/threads/:id/rows",
    params: ThreadParamsSchema,
    query: ListRowsQuerySchema,
    response: ListRowsResponseSchema,
  },
  patchThread: {
    method: "PATCH",
    path: "/threads/:id",
    params: ThreadParamsSchema,
    body: PatchThreadRequestSchema,
    response: ThreadResponseSchema,
  },
  /** "Move after…" of a node that has not started. */
  moveThread: {
    method: "POST",
    path: "/threads/:id/place",
    params: ThreadParamsSchema,
    body: MoveThreadRequestSchema,
    response: ThreadResponseSchema,
  },
  acceptTag: {
    method: "POST",
    path: "/threads/:id/tags/accept",
    params: ThreadParamsSchema,
    body: TagRequestSchema,
    response: ThreadResponseSchema,
  },
  dismissTag: {
    method: "POST",
    path: "/threads/:id/tags/dismiss",
    params: ThreadParamsSchema,
    body: TagRequestSchema,
    response: ThreadResponseSchema,
  },
  startThread: {
    method: "POST",
    path: "/threads/:id/start",
    params: ThreadParamsSchema,
    body: RequestOnlySchema,
    response: AckResponseSchema,
  },
  deleteThread: {
    method: "DELETE",
    path: "/threads/:id",
    params: ThreadParamsSchema,
    body: DeleteThreadRequestSchema,
    response: AckResponseSchema,
  },
} as const satisfies Record<string, ContractRoute>;
