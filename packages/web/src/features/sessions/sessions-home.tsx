import { useChatRows } from "@/features/chat-list/queries";
import { LEFT_COLUMN_QUERY } from "@/features/chat/page-frame";
import { useImproveRoot } from "@/features/improve/queries";
import { useMediaQuery } from "@/lib/use-media-query";
import { Navigate } from "@tanstack/react-router";
import { NewSession } from "./new-session";
import { sessionGroups } from "./session-rows";

/**
 * `/terminal`, beside the list: the session with the newest activity, or a new one when none is
 * open. On a phone the list is the page, so nothing opens by itself.
 */
export function SessionsHome({ projectId }: { projectId: string }) {
  const isWide = useMediaQuery(LEFT_COLUMN_QUERY);
  const chats = useChatRows({ archived: false });
  const improveRoot = useImproveRoot();
  if (!isWide || chats.data === undefined || improveRoot.data === undefined) return null;
  const newest = sessionGroups(chats.data, {
    currentId: undefined,
    folds: new Map(),
    hiddenRootId: improveRoot.data,
  })[0];
  if (newest === undefined) return <NewSession />;
  return (
    <Navigate
      to="/p/$projectId/r/$rootId/t/$threadId"
      params={{ projectId, rootId: newest.id, threadId: newest.id }}
      replace
    />
  );
}
