/**
 * `GET /threads/:id/entries`: one page of a thread's conversation history from Durable storage,
 * for the web's `ConversationTranscript` (`loadEarlier()`, `fillGap()`) once entries have left the
 * thread topic's window. Read-only.
 *
 * - `Conversation.entries(query, limit, cursor, context)` (`pi-durable/dist/harness/types.d.ts:900`)
 *   pages the fork-aware history: a fork's history includes its parent's entries up to the fork
 *   point. `EntryQuery` bounds are inclusive; `order` defaults to `descending`
 *   (`dist/types.d.ts:797-805`).
 * - The transcript's `EntryLoader` (`dist/harness/transcript.d.ts:24`) takes no cursor: it
 *   re-queries with id bounds, and reads a page without `next` as the end of what it asked for. So
 *   the response carries `more` (Durable's `next` was set) and never the cursor itself.
 */
import type { Context } from "@earendil-works/chord/context";
import type { EntryQuery, EntryRecord, Harness } from "@earendil-works/pi-durable";
import { zValidator } from "@hono/zod-validator";
import {
  apiRoutes,
  type ListEntriesQuery,
  type ListEntriesResponse,
} from "@pi-canopy/shared/api/endpoints";
import type { Hono } from "hono";
import { apiErrorResponse, badRequest } from "@/app/errors";
import type { ApiEnv } from "@/app/feature";
import type { ThreadProjection } from "@/features/threads/views/projection";
import { isEntryId } from "./thread-topic";

type ConversationEntryQuery = Omit<EntryQuery, "conversationId">;

export type ThreadEntriesResult =
  | { readonly kind: "ok"; readonly items: readonly EntryRecord[]; readonly more: boolean }
  | { readonly kind: "not_found"; readonly message: string }
  | { readonly kind: "bad_request"; readonly message: string };

/** The Durable query for parsed query-string bounds, or undefined when a bound is not an entry id. */
export function entryQueryOf(
  query: Pick<ListEntriesQuery, "minEntryId" | "maxEntryId" | "order">,
): ConversationEntryQuery | undefined {
  const { minEntryId, maxEntryId, order } = query;
  if (minEntryId !== undefined && !isEntryId(minEntryId)) return undefined;
  if (maxEntryId !== undefined && !isEntryId(maxEntryId)) return undefined;
  return {
    ...(minEntryId === undefined ? {} : { minEntryId }),
    ...(maxEntryId === undefined ? {} : { maxEntryId }),
    ...(order === undefined ? {} : { order }),
  };
}

/**
 * One page of thread `threadId`'s history. `not_found` for an unknown or deleted thread, or one
 * whose conversation Durable does not have.
 */
export async function readThreadEntries({
  projection,
  harness,
  threadId,
  query,
  context,
}: {
  projection: ThreadProjection;
  harness: Pick<Harness, "conversation">;
  threadId: string;
  query: ListEntriesQuery;
  context: Context;
}): Promise<ThreadEntriesResult> {
  const entryQuery = entryQueryOf(query);
  if (entryQuery === undefined) {
    return { kind: "bad_request", message: "Entry ids must be positive safe integers" };
  }
  await projection.ready();
  const thread = projection.thread(threadId);
  if (thread === undefined || thread.doc.deletedAt !== undefined) {
    return { kind: "not_found", message: "No such thread" };
  }
  const conversation = await harness.conversation(thread.conversationId, context);
  if (conversation === undefined) {
    return { kind: "not_found", message: "The thread has no conversation" };
  }
  const page = await conversation.entries(entryQuery, query.limit, undefined, context);
  return { kind: "ok", items: page.items, more: page.next !== undefined };
}

/** Registers `GET /threads/:id/entries` on the session-checked `/api` router. */
export function registerThreadEntriesRoute({
  api,
  harness,
  projection,
  context,
}: {
  api: Hono<ApiEnv>;
  harness: Pick<Harness, "conversation">;
  /** Read per request: the threads feature builds it in its own `routes` hook. */
  projection: () => ThreadProjection;
  context: Context;
}): void {
  const route = apiRoutes.listEntries;
  api.get(
    route.path,
    zValidator("param", route.params, (result) =>
      result.success ? undefined : badRequest(result.error),
    ),
    zValidator("query", route.query, (result) =>
      result.success ? undefined : badRequest(result.error),
    ),
    async (c) => {
      const result = await readThreadEntries({
        projection: projection(),
        harness,
        threadId: c.req.valid("param").id,
        query: c.req.valid("query"),
        context,
      });
      switch (result.kind) {
        case "ok":
          return c.json({
            items: [...result.items],
            more: result.more,
          } satisfies ListEntriesResponse);
        case "not_found":
          return apiErrorResponse({ status: 404, code: "not_found", message: result.message });
        case "bad_request":
          return apiErrorResponse({ status: 400, code: "bad_request", message: result.message });
        default: {
          const exhaustive: never = result;
          return exhaustive;
        }
      }
    },
  );
}
