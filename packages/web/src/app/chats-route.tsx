import { ChatListPage } from "@/features/chat-list/chat-list-page";
import { getRouteApi } from "@tanstack/react-router";

const route = getRouteApi("/app/p/$projectId/chats");

/**
 * The chat list, in its own chunk: the create-root form brings react-hook-form, its resolvers and
 * date-fns, which the sign-in screen and the graph never need.
 */
export function ChatsRoute() {
  const { archived } = route.useSearch();
  const navigate = route.useNavigate();
  return (
    <ChatListPage
      archived={archived === true}
      onArchivedChange={(next) =>
        void navigate({ search: next ? { archived: true } : {}, replace: true })
      }
    />
  );
}
