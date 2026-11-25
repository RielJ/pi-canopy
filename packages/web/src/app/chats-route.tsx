import { ChatListPage } from "@/features/chat-list/chat-list-page";
import { getRouteApi } from "@tanstack/react-router";

const route = getRouteApi("/app/p/$projectId/chats");

/**
 * Chats, in its own chunk: the create-root form brings react-hook-form, its resolvers and
 * date-fns, which the sign-in screen and the graph never need.
 */
export function ChatsRoute() {
  return <ChatListPage search={route.useSearch()} />;
}
