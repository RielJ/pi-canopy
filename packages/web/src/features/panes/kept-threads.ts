import { openChatRowsQuery } from "@/features/chat-list/queries";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { PaneContent, ThreadContent } from "./layout";

/** Chats that stay mounted below lg, the one on screen included. Each is a whole chat's DOM. */
export const KEPT_CHATS = 4;

const NONE: readonly ThreadContent[] = [];

/** `kept` with `content` as the newest; the oldest goes past the limit. The same list if nothing changes. */
export function keepThread(
  kept: readonly ThreadContent[],
  content: PaneContent | undefined,
): readonly ThreadContent[] {
  if (content?.kind !== "thread") return kept;
  const [newest] = kept;
  if (newest?.threadId === content.threadId && newest.rootId === content.rootId) return kept;
  const others = kept.filter(({ threadId }) => threadId !== content.threadId);
  return [content, ...others].slice(0, KEPT_CHATS);
}

/** `kept` without the threads that are gone (archived, removed); the one on screen stays. */
export function dropClosed(
  kept: readonly ThreadContent[],
  openIds: ReadonlySet<string>,
  shownId: string | undefined,
): readonly ThreadContent[] {
  const left = kept.filter(({ threadId }) => threadId === shownId || openIds.has(threadId));
  return left.length === kept.length ? kept : left;
}

/**
 * The chats visited last, newest first, so going back to one shows it as it was left instead of
 * building it again. Empty while `enabled` is false: from lg up the panes show side by side.
 */
export function useKeptThreads({
  projectId,
  content,
  enabled,
}: {
  projectId: string;
  /** What the URL names. */
  content: PaneContent | undefined;
  enabled: boolean;
}): readonly ThreadContent[] {
  const [kept, setKept] = useState(NONE);
  const { data: openIds } = useQuery({
    ...openChatRowsQuery(projectId),
    enabled: enabled && kept.length > 0,
    // Structurally shared: a status change re-renders nothing.
    select: ({ chats }) => chats.map(({ id }) => id),
  });
  const visited = enabled ? keepThread(kept, content) : NONE;
  const shownId = content?.kind === "thread" ? content.threadId : undefined;
  const next = openIds === undefined ? visited : dropClosed(visited, new Set(openIds), shownId);
  if (next !== kept) setKept(next);
  return next;
}
