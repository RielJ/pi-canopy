import { ChatPage } from "@/features/chat/chat-page";
import { useImproveRoot, useImproveThreads } from "./queries";
import { RestartNote } from "./restart-note";

/** `$projectId` comes from the current URL: a link without params keeps the current ones. */
const BACK = { to: "/p/$projectId/improve", label: "Back to Improve" } as const;

/**
 * W13.4: the normal chat view inside the Improve tab, with a back arrow to `/improve` and the
 * restart note once a Build thread is Done (W13.6). The subline reads `model · Mode · status`.
 * Waits for the project's roots (usually cached by the nav) so the chat subscribes to the Improve
 * root, not a guess.
 */
export function ImproveChat({ threadId }: { threadId: string }) {
  const { data } = useImproveRoot();
  const rootId = data ?? undefined;
  const { data: threads } = useImproveThreads(rootId);
  const thread = threads?.find((item) => item.id === threadId);
  if (data === undefined) return null;
  return (
    <ChatPage
      threadId={threadId}
      rootId={rootId}
      back={BACK}
      statusInSubline
      titleNote={thread === undefined ? null : <RestartNote thread={thread} />}
    />
  );
}
