import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { contractRequest } from "@/lib/api/client";
import { useGraphNode, useGraphSubscription } from "@/features/sync/sync-provider";
import type { ThreadState } from "@/features/sync/thread-store";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useStore, type StoreApi } from "zustand";
import { useThreadFacts } from "../header/thread-facts";
import { rowsSelectorFor } from "../transcript/rows-selector";

/** The build message waiting in the queue (W7.2), with its place when the live status has one. */
export type QueuedBubbleView = {
  readonly text: string;
  readonly imageCount: number;
  readonly position: number | undefined;
};

/**
 * W7.2: the thread's waiting build message, or `undefined`. The message is the thread's `queued`
 * transcript row, which the server removes when the run starts and sends the real first message
 * in its place, so the bubble hands over without a gap or a duplicate. The bubble stands for that
 * row only while the thread's status is `queued` (a follow-up queued during a run stays a row in
 * the transcript); the transcript skips the row it claims.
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
  const thread = useThreadFacts(threadId);
  const live = useGraphNode(useGraphSubscription(rootId), threadId);
  const status = live?.status ?? thread?.status;
  const queued = useStore(store, rowsSelectorFor(store)).findLast((row) => row.kind === "queued");
  if (queued?.kind !== "queued" || status?.kind !== "queued") return undefined;
  return { text: queued.text, imageCount: queued.imageCount, position: status.position };
}

/** Cancel removes the queue item and the waiting message (abort on a queued thread). */
function useCancelQueued(threadId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => contractRequest("abort", { params: { id: threadId }, body: {} }),
    // The bubble leaves with the server's `thread.rows`, so Cancel stays busy until then.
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
