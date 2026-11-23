import { useThreads } from "@/features/chat-list";
import { ThreadActionsMenu } from "@/features/thread-actions";
import { BranchChip, ThreadStatusChip } from "@/features/threads";
import type { ReactNode } from "react";
import { TOP_BAR_ATTRIBUTE } from "./top-bars";

const TOP_BAR = { [TOP_BAR_ATTRIBUTE]: "" };

/**
 * The chat's sticky bar under the app header: the thread's title and chips, ⋯ Thread actions, and
 * the sync notice under them. The title comes from the thread list, which most visits have
 * loaded already.
 */
export function ChatTopBar({
  threadId,
  notice,
  leading,
}: {
  threadId: string;
  notice?: ReactNode;
  /** Before the title: the desktop "Show outline" button while the outline is hidden. */
  leading?: ReactNode;
}) {
  const { data: threads } = useThreads(false);
  const thread = threads?.find((item) => item.id === threadId);
  return (
    <div
      {...TOP_BAR}
      className="sticky top-[calc(3.5rem+env(safe-area-inset-top))] z-[5] border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80"
    >
      <div className="mx-auto flex h-12 w-full max-w-3xl items-center gap-2 pr-2 pl-4">
        {leading}
        <h1 className="min-w-0 flex-1 truncate text-sm font-medium">{thread?.title}</h1>
        {thread === undefined ? null : (
          <span className="flex shrink-0 items-center gap-1.5">
            {thread.kind === "head" ? null : <BranchChip className="hidden sm:inline-flex" />}
            <ThreadStatusChip status={thread.status} />
          </span>
        )}
        <ThreadActionsMenu thread={thread} />
      </div>
      {notice}
    </div>
  );
}
