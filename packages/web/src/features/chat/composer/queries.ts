import { apiRequest } from "@/lib/api/client";
import type { WhenBusy } from "@pi-canopy/shared/api/endpoints";
import type { ImageAttachment } from "@pi-canopy/shared/api/image-attachment";
import type { ThreadMode } from "@pi-canopy/shared/threads/thread-fields";
import { useMutation, useQueryClient } from "@tanstack/react-query";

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
 * POST /threads/:id/messages. The reply streams over the sync socket; the transcript sees the new
 * entry (or the queued inbox item) from `thread.ops`. The first send to a draft branch activates
 * it (W5.1), so the thread list is refetched: lifecycle and brief come from there.
 */
export function useSendMessage(threadId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ text, images, requestId, startAnyway, mode, whenBusy }: SendInput) =>
      apiRequest("sendMessage", {
        params: { id: threadId },
        body: {
          text,
          ...(images.length === 0 ? {} : { images: [...images] }),
          ...(startAnyway === undefined ? {} : { startAnyway }),
          ...(mode === undefined ? {} : { mode }),
          ...(whenBusy === undefined ? {} : { whenBusy }),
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
