import { contractRequest } from "@/lib/api/client";
import type {
  PreviewState,
  ThreadPreviewsResponse,
} from "@pi-canopy/shared/contract/previews/preview";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

/** A preview still on its way up: the list polls fast until it is ready or failed. */
export function isSettling(state: PreviewState): boolean {
  return state === "preparing" || state === "starting";
}

/** Holds a port and a process: it can be stopped. */
export function isActive(state: PreviewState): boolean {
  return isSettling(state) || state === "ready";
}

/**
 * How often the list refetches: every 1.5 s while a preview comes up, every 15 s while one runs
 * (its state, the `behind` count, an idle stop), and not at all otherwise. Previews change only
 * through these buttons or the process, so nothing pushes them.
 */
export function previewsRefetchInterval(data: ThreadPreviewsResponse | undefined): number | false {
  const states = (data?.previews ?? []).map((preview) => preview.state);
  if (states.some(isSettling)) return 1500;
  if (states.includes("ready")) return 15_000;
  return false;
}

function previewsKey(threadId: string) {
  return ["threadPreviews", threadId] as const;
}

/** `GET /threads/:id/previews`: the project's preview commands and this thread's previews. */
export function useThreadPreviews(threadId: string) {
  return useQuery({
    queryKey: previewsKey(threadId),
    queryFn: ({ signal }) =>
      contractRequest("threadPreviews", { params: { id: threadId }, signal }),
    refetchInterval: (query) => previewsRefetchInterval(query.state.data),
  });
}

/** Start, Stop and Refresh; each refetches the list, which then polls until the preview settles. */
export function usePreviewActions(threadId: string) {
  const queryClient = useQueryClient();
  const onSettled = () => queryClient.invalidateQueries({ queryKey: previewsKey(threadId) });
  const start = useMutation({
    mutationFn: (name: string) =>
      contractRequest("startPreview", { params: { id: threadId }, body: { name } }),
    onSettled,
  });
  const stop = useMutation({
    mutationFn: (previewId: string) =>
      contractRequest("stopPreview", { params: { previewId }, body: {} }),
    onSettled,
  });
  const refresh = useMutation({
    mutationFn: (previewId: string) =>
      contractRequest("refreshPreview", { params: { previewId }, body: {} }),
    onSettled,
  });
  return { start, stop, refresh };
}

/** `GET /previews/:id/log` while the Log fold is open; every 2 s while the preview runs. */
export function usePreviewLog({
  previewId,
  enabled,
  live,
}: {
  previewId: string;
  enabled: boolean;
  live: boolean;
}) {
  return useQuery({
    queryKey: ["previewLog", previewId],
    queryFn: ({ signal }) => contractRequest("previewLog", { params: { previewId }, signal }),
    enabled,
    refetchInterval: live ? 2000 : false,
  });
}
