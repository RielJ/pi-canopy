import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { apiRequest } from "@/lib/api/client";
import { useGraphNode, useGraphSubscription } from "@/features/sync/sync-provider";
import type { ThreadState } from "@/features/sync/thread-store";
import type { QueuedMessage } from "@pi-canopy/shared/api/views";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { useStore, type StoreApi } from "zustand";
import { useThreadItem } from "../header/chat-top-bar";
import { rowsSelectorFor } from "../transcript/rows-selector";
import { userText, type TranscriptRow } from "../transcript/transcript-model";

/** The build message waiting in the queue (W7.2), with its place when the live status has one. */
export type QueuedBubbleView = QueuedMessage & { readonly position: number | undefined };

function lastUserText(rows: readonly TranscriptRow[]): string | undefined {
  const last = rows.findLast((row) => row.kind === "user");
  return last?.kind === "user" ? userText(last.message.content) : undefined;
}

/**
 * W7.2: the thread's waiting build message, or `undefined`. The message comes from `GET /threads`
 * (the graph topic does not carry it), so the list is refetched when the live status leaves
 * `queued`. Between the run starting and that refetch, the bubble stays until the transcript holds
 * the message, so it hands over to the real first message without a gap or a duplicate.
 */
export function useQueuedBubble({
  threadId,
  rootId,
  store,
}: {
  threadId: string;
  rootId: string;
  store: StoreApi<ThreadState>;
}): QueuedBubbleView | undefined {
  const queryClient = useQueryClient();
  const thread = useThreadItem(threadId);
  const live = useGraphNode(useGraphSubscription(rootId), threadId);
  const status = live?.status ?? thread?.status;
  const delivered = lastUserText(useStore(store, rowsSelectorFor(store)));

  const kind = status?.kind;
  const previous = useRef(kind);
  useEffect(() => {
    const was = previous.current;
    previous.current = kind;
    if (was === "queued" && kind !== "queued") {
      void queryClient.invalidateQueries({ queryKey: ["threads"] });
    }
  }, [kind, queryClient]);

  const queued = thread?.queuedMessage;
  if (queued === undefined || status === undefined) return undefined;
  if (status.kind === "queued") return { ...queued, position: status.position };
  return delivered === queued.text ? undefined : { ...queued, position: undefined };
}

/** Cancel removes the queue item and the waiting message (abort on a queued thread). */
function useCancelQueued(threadId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => apiRequest("abort", { params: { id: threadId }, body: {} }),
    // The bubble leaves with the refetched list, so Cancel stays busy until then.
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["threads"] }),
    onError: () => toast.error("Couldn't cancel the build"),
  });
}

function imageLabel(count: number): string {
  return count === 1 ? "1 image" : `${count} images`;
}

/** The queued message as a dimmed user bubble, with its queue line and Cancel. */
export function QueuedBubble({ threadId, view }: { threadId: string; view: QueuedBubbleView }) {
  const cancel = useCancelQueued(threadId);
  const place = view.position === undefined ? "Queued" : `Queued #${view.position}`;
  return (
    <div className="flex flex-col items-end gap-1.5" data-role="queued-build">
      <div className="flex max-w-[85%] min-w-0 flex-col items-end gap-1 opacity-60">
        {view.imageCount === 0 ? null : (
          <span className="text-xs text-muted-foreground">{imageLabel(view.imageCount)}</span>
        )}
        {view.text === "" ? null : (
          <div className="min-w-0 rounded-2xl bg-secondary px-4 py-2.5 text-sm whitespace-pre-wrap text-secondary-foreground">
            {view.text}
          </div>
        )}
      </div>
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <span role="status">{place} · Starts when a worktree is free</span>
        <Button
          variant="ghost"
          size="xs"
          className="pointer-coarse:h-9"
          disabled={cancel.isPending}
          onClick={() => cancel.mutate()}
        >
          {cancel.isPending ? <Spinner data-icon="inline-start" /> : null}
          Cancel
        </Button>
      </div>
    </div>
  );
}
