import { contractRequest } from "@/lib/api/client";
import { useQueryClient } from "@tanstack/react-query";
import type { WhenBusy } from "@pi-canopy/shared/contract/threads/message-requests";
import type { ImageAttachment } from "@pi-canopy/shared/contract/threads/image-attachment";
import type { ThreadMode } from "@pi-canopy/shared/contract/threads/thread-fields";
import { useMemo } from "react";

export type SendInput = {
  readonly text: string;
  readonly images: readonly ImageAttachment[];
  /** One per draft: a retry of the same draft reuses it, so the server sends it once (§5.4). */
  readonly requestId: string;
  /** W5.2: start a draft branch although a dependency is not Done (after the user confirms). */
  readonly startAnyway?: true;
  /** W7.1: ▷ Build sends with `build`, which switches the thread to build mode. */
  readonly mode?: ThreadMode;
  /** FR-22a: sent only while a run is active; the server treats an absent value as `steer`. */
  readonly whenBusy?: WhenBusy;
};

/**
 * Where a chat's messages go. The composer and transcript work against this, not a thread id, so
 * the same chat body drives a canopy thread and a Terminal tab.
 */
export type ChatSource = {
  /** The sync key the transcript follows: a thread id, or `terminal:<tabId>` for a tab. */
  readonly id: string;
  /** Sends one draft; the reply streams over the sync socket. Rejects with the API error. */
  readonly send: (input: SendInput) => Promise<unknown>;
  /** Stops the run in flight; its end arrives over the socket. */
  readonly abort: () => Promise<unknown>;
};

/** POST /threads/:id/messages and /abort. */
export function threadChatSource({
  threadId,
  onSent,
}: {
  threadId: string;
  /** After a send succeeds (the thread list refetch). */
  onSent?: () => void;
}): ChatSource {
  return {
    id: threadId,
    send: async ({ text, images, requestId, startAnyway, mode, whenBusy }) => {
      const result = await contractRequest("sendMessage", {
        params: { id: threadId },
        body: {
          text,
          ...(images.length === 0 ? {} : { images: [...images] }),
          ...(startAnyway === undefined ? {} : { startAnyway }),
          ...(mode === undefined ? {} : { mode }),
          ...(whenBusy === undefined ? {} : { whenBusy }),
        },
        requestId,
      });
      onSent?.();
      return result;
    },
    abort: () => contractRequest("abort", { params: { id: threadId }, body: {} }),
  };
}

/**
 * A thread's source. The first send to a draft branch activates it (W5.1), so a send refetches the
 * thread list: lifecycle and brief come from there.
 */
export function useThreadChatSource(threadId: string): ChatSource {
  const queryClient = useQueryClient();
  return useMemo(
    () =>
      threadChatSource({
        threadId,
        onSent: () => void queryClient.invalidateQueries({ queryKey: ["threads"] }),
      }),
    [threadId, queryClient],
  );
}
