import { apiRequest } from "@/lib/api";
import type { ImageAttachment } from "@pi-canopy/shared";
import { useMutation } from "@tanstack/react-query";

export type SendInput = {
  readonly text: string;
  readonly images: readonly ImageAttachment[];
  /** One per draft: a retry of the same draft reuses it, so the server sends it once (§5.4). */
  readonly requestId: string;
};

/**
 * POST /threads/:id/messages. The reply streams over the sync socket, so success needs no cache
 * update; the transcript sees the new entry (or the queued inbox item) from `thread.ops`.
 */
export function useSendMessage(threadId: string) {
  return useMutation({
    mutationFn: ({ text, images, requestId }: SendInput) =>
      apiRequest("sendMessage", {
        params: { id: threadId },
        body: { text, ...(images.length === 0 ? {} : { images: [...images] }) },
        requestId,
      }),
  });
}

/** POST /threads/:id/abort: stops the run in flight. The run's end arrives over the socket. */
export function useAbortRun(threadId: string) {
  return useMutation({
    mutationFn: () => apiRequest("abort", { params: { id: threadId }, body: {} }),
  });
}
