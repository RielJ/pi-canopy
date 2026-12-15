import { useMutation } from "@tanstack/react-query";
import { type ChatSource, type SendInput, useThreadChatSource } from "../chat-source";

/** Sends a draft to the source. The reply streams over the sync socket. */
export function useChatSend(source: ChatSource) {
  return useMutation({ mutationFn: (input: SendInput) => source.send(input) });
}

/** Stops the source's run in flight. The run's end arrives over the socket. */
export function useChatAbort(source: ChatSource) {
  return useMutation({ mutationFn: () => source.abort() });
}

/**
 * POST /threads/:id/messages. The transcript sees the new entry (or the queued inbox item) from
 * `thread.ops`; the thread list is refetched (see `useThreadChatSource`).
 */
export function useSendMessage(threadId: string) {
  return useChatSend(useThreadChatSource(threadId));
}
