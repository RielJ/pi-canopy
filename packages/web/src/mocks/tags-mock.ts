import {
  AcceptTagRequestSchema,
  DismissTagRequestSchema,
  ThreadRowResponseSchema,
  type ApiError,
} from "@pi-canopy/shared/api/endpoints";
import type { ChatListItem } from "@pi-canopy/shared/api/views";
import { MAX_TAGS_PER_THREAD } from "@pi-canopy/shared/threads/tags";
import { http, HttpResponse } from "msw";

/** One valid `POST /api/threads/:id/tags/{accept,dismiss}`. */
export interface TagAction {
  threadId: string;
  action: "accept" | "dismiss";
  tag: string;
  requestId: string;
}

/** What the FR-11a tag routes read and write. */
export interface TagsMockState {
  threads: ChatListItem[];
  /** Every valid accept or dismiss, in order. */
  tagActions: TagAction[];
}

type ApiErrorResponse = (
  status: number,
  code: ApiError["error"]["code"],
  message: string,
) => Response;

/** A PATCH's `tags` applied to a row: a tag that becomes a user tag leaves `suggestedTags`. */
export function withTags(thread: ChatListItem, tags: readonly string[]): ChatListItem {
  return {
    ...thread,
    tags: [...tags],
    suggestedTags: (thread.suggestedTags ?? []).filter((tag) => !tags.includes(tag)),
  };
}

/**
 * `POST /api/threads/:id/tags/accept` and `/dismiss` (FR-11a), with the server's 409s: the tag
 * must be in `suggestedTags`, and accept refuses a ninth tag. `onChanged` pushes the root graph.
 */
export function tagHandlers({
  state,
  wait,
  apiError,
  onChanged,
}: {
  state: TagsMockState;
  wait: () => Promise<void>;
  apiError: ApiErrorResponse;
  onChanged: (thread: ChatListItem) => void;
}) {
  // Dismissed tags per thread; the client never reads them, so they stay in the mock.
  const dismissed = new Map<string, Set<string>>();
  const route = (action: TagAction["action"]) =>
    http.post(`/api/threads/:id/tags/${action}`, async ({ request, params }) => {
      await wait();
      const schema = action === "accept" ? AcceptTagRequestSchema : DismissTagRequestSchema;
      const body = schema.safeParse(await request.json());
      if (!body.success) return apiError(400, "bad_request", body.error.message);
      const threadId = String(params.id);
      const thread = state.threads.find((t) => t.id === threadId);
      if (thread === undefined) return apiError(404, "not_found", "No such thread");
      const { tag, requestId } = body.data;
      const tags = thread.tags ?? [];
      const suggested = thread.suggestedTags ?? [];
      let updated = thread;
      if (action === "accept" && !tags.includes(tag)) {
        if (!suggested.includes(tag)) return apiError(409, "conflict", `"${tag}" is not suggested`);
        if (tags.length >= MAX_TAGS_PER_THREAD) {
          return apiError(409, "conflict", `A thread has at most ${MAX_TAGS_PER_THREAD} tags`);
        }
        updated = withTags(thread, [...tags, tag]);
      }
      const gone = dismissed.get(threadId) ?? new Set();
      if (action === "dismiss" && !gone.has(tag)) {
        if (!suggested.includes(tag)) return apiError(409, "conflict", `"${tag}" is not suggested`);
        dismissed.set(threadId, gone.add(tag));
        updated = { ...thread, suggestedTags: suggested.filter((t) => t !== tag) };
      }
      state.tagActions.push({ threadId, action, tag, requestId });
      state.threads = state.threads.map((t) => (t.id === threadId ? updated : t));
      if (updated !== thread) onChanged(updated);
      return HttpResponse.json(ThreadRowResponseSchema.parse({ thread: updated }));
    });
  return [route("accept"), route("dismiss")];
}
