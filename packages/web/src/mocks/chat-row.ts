import type { ChatRow } from "@pi-canopy/shared/contract/threads/chat-list";
import type { ChatListItem } from "@pi-canopy/shared/api/views";

/**
 * The contract's `ChatRow` of a mock thread: the fixtures still hold `ChatListItem`s, which carry
 * everything a row does except the harness and, optionally, the short id and tags.
 */
export function chatRowOf(thread: ChatListItem): ChatRow {
  return {
    id: thread.id,
    shortId: thread.shortId ?? thread.id,
    rootId: thread.rootId,
    parentId: thread.parentId,
    kind: thread.kind,
    title: thread.title,
    mode: thread.mode,
    lifecycle: thread.lifecycle,
    status: thread.status,
    archived: thread.archived,
    lastActivityAt: thread.lastActivityAt,
    tags: thread.tags ?? [],
    harness: "pi",
    messageCount: thread.messageCount,
    ...(thread.archivedAncestor === undefined ? {} : { archivedAncestor: thread.archivedAncestor }),
    ...(thread.closed === undefined ? {} : { closed: thread.closed }),
  };
}
