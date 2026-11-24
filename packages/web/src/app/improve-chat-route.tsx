import { ImproveChat } from "@/features/improve/improve-chat";
import { getRouteApi } from "@tanstack/react-router";

const route = getRouteApi("/app/p/$projectId/improve/t/$threadId");

/** `/p/$projectId/improve/t/$threadId` (W13.4): the normal chat view, inside the Improve tab. */
export function ImproveChatRoute() {
  const { threadId } = route.useParams();
  return <ImproveChat threadId={threadId} />;
}
