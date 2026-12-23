import { ChatPage } from "@/features/chat/chat-page";
import { useThreadFacts } from "@/features/chat/header/thread-facts";
import { getRouteApi, Navigate } from "@tanstack/react-router";

const route = getRouteApi("/app/p/$projectId/sessions/r/$rootId/t/$threadId");

/**
 * The thread route's page, in its own chunk: the chat view brings the markdown pipeline and the
 * virtual list, which the sign-in screen and the chat list never need.
 *
 * A link can name a session the thread is no longer in (a Grow chat became its own session), so a
 * thread whose header names another one goes there.
 */
export function ThreadRoute() {
  const { projectId, rootId, threadId } = route.useParams();
  const actualRootId = useThreadFacts(threadId)?.rootId;
  if (actualRootId !== undefined && actualRootId !== rootId) {
    return (
      <Navigate
        to="/p/$projectId/r/$rootId/t/$threadId"
        params={{ projectId, rootId: actualRootId, threadId }}
        search={(search) => search}
        replace
      />
    );
  }
  return <ChatPage threadId={threadId} besideSessions />;
}
