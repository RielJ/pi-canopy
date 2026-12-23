import { ChatPage } from "@/features/chat/chat-page";
import { ImproveRedirect } from "@/features/improve/improve-redirect";
import { getRouteApi } from "@tanstack/react-router";

const route = getRouteApi("/app/p/$projectId/sessions/r/$rootId/t/$threadId");

/**
 * The thread route's page, in its own chunk: the chat view brings the markdown pipeline and the
 * virtual list, which the sign-in screen and the chat list never need.
 */
export function ThreadRoute() {
  const { rootId, threadId } = route.useParams();
  return (
    <ImproveRedirect rootId={rootId} threadId={threadId}>
      <ChatPage threadId={threadId} besideSessions />
    </ImproveRedirect>
  );
}
