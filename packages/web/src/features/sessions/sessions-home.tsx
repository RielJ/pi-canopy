import { useChatRows } from "@/features/chat-list/queries";
import { LEFT_COLUMN_QUERY } from "@/features/chat/page-frame";
import type { PaneContent } from "@/features/panes/layout";
import { useMediaQuery } from "@/lib/use-media-query";
import { Navigate } from "@tanstack/react-router";
import { useDoneSessions } from "./done-sessions";
import { NewSession } from "./new-session";
import { sessionGroups } from "./session-rows";

/**
 * `/terminal`, beside the list: the panes as they were when several are saved, else the session with
 * the newest activity that is not done, or a new one when there is none. On a phone the list is the page, so nothing opens by itself.
 */
export function SessionsHome({
  projectId,
  saved,
}: {
  projectId: string;
  /** The focused pane of a saved layout with several. */
  saved: PaneContent | undefined;
}) {
  const isWide = useMediaQuery(LEFT_COLUMN_QUERY);
  const chats = useChatRows({ archived: false });
  const done = useDoneSessions(chats.data);
  if (!isWide || chats.data === undefined || done === undefined) return null;
  if (saved !== undefined && saved.kind === "thread") {
    const { rootId, threadId } = saved;
    return (
      <Navigate
        to="/p/$projectId/r/$rootId/t/$threadId"
        params={{ projectId, rootId, threadId }}
        replace
      />
    );
  }
  if (saved !== undefined) {
    return <Navigate to="/p/$projectId/terminal/new" params={{ projectId }} replace />;
  }
  const newest = sessionGroups(chats.data, {
    currentId: undefined,
    folds: new Map(),
  }).find(({ id }) => !done.has(id));
  if (newest === undefined) return <NewSession />;
  return (
    <Navigate
      to="/p/$projectId/r/$rootId/t/$threadId"
      params={{ projectId, rootId: newest.id, threadId: newest.id }}
      replace
    />
  );
}
