import { useThreads } from "@/features/chat-list";
import { Link } from "@tanstack/react-router";
import { GitForkIcon, SignpostIcon } from "lucide-react";
import type { ReactNode } from "react";
import { NoticeLine } from "./message-rows";

/**
 * The system line at the top of a branch (spec §1): "Forked from <parent>" or "Side quest from
 * <parent>", the parent's title linking back to it. Undefined for a HEAD, or while the thread list
 * that names the parent is loading.
 */
export function useOriginNotice(threadId: string): ReactNode {
  const { data: threads } = useThreads(false);
  const thread = threads?.find((item) => item.id === threadId);
  if (thread === undefined || thread.kind === "head" || thread.parentId === null) return undefined;
  const parentId = thread.parentId;
  const parent = threads?.find((item) => item.id === parentId);
  const sideQuest = thread.kind === "side_quest";
  return (
    <NoticeLine icon={sideQuest ? SignpostIcon : GitForkIcon}>
      {sideQuest ? "Side quest from " : "Forked from "}
      <Link
        to="/r/$rootId/t/$threadId"
        params={{ rootId: thread.rootId, threadId: parentId }}
        className="font-medium text-foreground underline-offset-3 hover:underline"
      >
        {parent?.title ?? "the parent chat"}
      </Link>
    </NoticeLine>
  );
}
