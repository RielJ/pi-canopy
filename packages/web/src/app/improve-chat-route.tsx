import { ChatPage } from "@/features/chat/chat-page";
import { getRouteApi } from "@tanstack/react-router";

const route = getRouteApi("/app/improve/t/$threadId");

/** `/improve/t/$threadId` (W13.4): the normal chat view, inside the Improve tab. */
export function ImproveChatRoute() {
  const { threadId } = route.useParams();
  return <ChatPage threadId={threadId} />;
}
