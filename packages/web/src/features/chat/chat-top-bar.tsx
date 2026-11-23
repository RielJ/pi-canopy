import { useThreads } from "@/features/chat-list";
import { useGraphNode, useGraphSubscription } from "@/features/sync";
import { BranchChip, ThreadStatusChip } from "@/features/threads";
import type { ChatListItem } from "@pi-canopy/shared";
import type { ReactNode } from "react";
import { TOP_BAR_ATTRIBUTE } from "./top-bars";

const TOP_BAR = { [TOP_BAR_ATTRIBUTE]: "" };

/** The open thread's list item (title, kind, status), or undefined until the list loads. */
export function useThreadItem(threadId: string): ChatListItem | undefined {
  const { data: threads } = useThreads(false);
  return threads?.find((item) => item.id === threadId);
}

/**
 * The chat's sticky bar under the app header: the thread's title and chips, and the sync notice
 * under them. ⋯ Thread actions lives in the composer toolbar (spec §1). The title comes from
 * the thread list, which most visits have loaded already. The status comes from the root's graph
 * topic, the live status the graph and the fork card show; the list's status (fetched once) is
 * only the fallback until the graph lists the thread.
 */
export function ChatTopBar({
  threadId,
  rootId,
  notice,
  leading,
}: {
  threadId: string;
  rootId: string;
  notice?: ReactNode;
  /** Before the title: the desktop "Show outline" button while the outline is hidden. */
  leading?: ReactNode;
}) {
  const thread = useThreadItem(threadId);
  const live = useGraphNode(useGraphSubscription(rootId), threadId);
  return (
    <div
      {...TOP_BAR}
      className="sticky top-[calc(3.5rem+env(safe-area-inset-top))] z-[5] border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80"
    >
      <div className="mx-auto flex h-12 w-full max-w-3xl items-center gap-2 px-4">
        {leading}
        <h1 className="min-w-0 flex-1 truncate text-sm font-medium">{thread?.title}</h1>
        {thread === undefined ? null : (
          <span className="flex shrink-0 items-center gap-1.5">
            {thread.kind === "head" ? null : <BranchChip className="hidden sm:inline-flex" />}
            <ThreadStatusChip status={live?.status ?? thread.status} />
          </span>
        )}
      </div>
      {notice}
    </div>
  );
}
