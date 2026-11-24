import { apiRequest } from "@/lib/api/client";
import type { ImageAttachment } from "@pi-canopy/shared/api/image-attachment";
import { useMutation, useQueryClient } from "@tanstack/react-query";

export type SendInput = {
  readonly text: string;
  readonly images: readonly ImageAttachment[];
  /** One per draft: a retry of the same draft reuses it, so the server sends it once (§5.4). */
  readonly requestId: string;
  /** W5.2: start a draft branch although a dependency is not Done (after the user confirms). */
  readonly startAnyway?: true;
};

/**
 * POST /threads/:id/messages. The reply streams over the sync socket; the transcript sees the new
 * entry (or the queued inbox item) from `thread.ops`. The first send to a draft branch activates
 * it (W5.1), so the thread list is refetched: lifecycle and brief come from there.
 */
export function useSendMessage(threadId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ text, images, requestId, startAnyway }: SendInput) =>
      apiRequest("sendMessage", {
        params: { id: threadId },
        body: {
          text,
          ...(images.length === 0 ? {} : { images: [...images] }),
          ...(startAnyway === undefined ? {} : { startAnyway }),
        },
        requestId,
      }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["threads"] }),
  });
}

/** POST /threads/:id/abort: stops the run in flight. The run's end arrives over the socket. */
export function useAbortRun(threadId: string) {
  return useMutation({
    mutationFn: () => apiRequest("abort", { params: { id: threadId }, body: {} }),
  });
}
