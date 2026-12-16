import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { contractRequest } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/errors";
import { useRequestId } from "@/lib/use-request-id";
import { cn } from "@/lib/utils";
import type { ChatListItem } from "@pi-canopy/shared/api/views";
import { useMutation, useQueryClient, type Query } from "@tanstack/react-query";
import { Markdown } from "@/features/chat/content/markdown";
import { FlagIcon } from "lucide-react";
import { useId } from "react";
import { toast } from "sonner";

type ThreadList = { threads: ChatListItem[] };

/**
 * The cached thread lists: `["threads", { … }]` (the chat list and the Improve list). Leaves out
 * `["threads", id, "files", …]`, which holds file bodies.
 */
const THREAD_LISTS = {
  queryKey: ["threads"],
  predicate: (query: Query) => typeof query.queryKey[1] === "object",
};

/** The driver as the server leaves it after a confirm: Done, with no completion waiting. */
function markDone(data: ThreadList | undefined, threadId: string): ThreadList | undefined {
  if (data === undefined || !Array.isArray(data.threads)) return data;
  return {
    ...data,
    threads: data.threads.map((thread) => {
      if (thread.id !== threadId) return thread;
      const { pendingCompletion: _confirmed, ...rest } = thread;
      return { ...rest, status: { kind: "done" } };
    }),
  };
}

/**
 * `POST /threads/:id/feature-complete` (FR-I11). The server marks the driver Done and clears its
 * `pendingCompletion`. The cached lists show that at once (F46) and go back on an error; the lists
 * refetch either way.
 */
export function useConfirmFeatureComplete(threadId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (requestId: string) =>
      contractRequest("confirmFeatureComplete", {
        params: { id: threadId },
        body: { requestId },
        requestId,
      }),
    onMutate: async () => {
      // A list refetch already in flight would land after this and bring the card back.
      await queryClient.cancelQueries(THREAD_LISTS);
      const before = queryClient.getQueriesData<ThreadList>(THREAD_LISTS);
      queryClient.setQueriesData<ThreadList>(THREAD_LISTS, (data) => markDone(data, threadId));
      return { before };
    },
    onSuccess: () => toast.success("Feature marked complete"),
    onError: (error, _requestId, context) => {
      for (const [key, data] of context?.before ?? []) queryClient.setQueryData(key, data);
      toast.error("Couldn't confirm the feature", { description: errorMessage(error) });
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["threads"] }),
  });
}

/**
 * The driver's `propose_complete` waiting for the user (FR-I11): its summary and **Confirm
 * feature complete**. Shown on the Improve row and in the driver's chat. One click sends one
 * request; a retry after a failure reuses its `requestId`. A tinted section with no border of its
 * own: on the Improve page it sits inside a bordered list row, and a second border nests a card.
 */
export function FeatureCompleteCard({
  threadId,
  summary,
  className,
}: {
  threadId: string;
  summary: string;
  className?: string;
}) {
  const confirm = useConfirmFeatureComplete(threadId);
  const requestId = useRequestId();
  const titleId = useId();
  return (
    <section
      aria-labelledby={titleId}
      className={cn(
        "relative z-10 grid grid-cols-[auto_minmax(0,1fr)] gap-x-2.5 gap-y-1 rounded-lg bg-muted/60 px-3 py-2 text-sm",
        className,
      )}
    >
      <FlagIcon aria-hidden className="mt-0.5 size-4 text-muted-foreground" />
      <h2 id={titleId} className="text-sm font-semibold">
        Feature ready to confirm
      </h2>
      <div className="col-start-2 flex flex-col items-start gap-3">
        {/* Long summaries scroll in place, so Confirm stays next to them. */}
        <div className="max-h-48 w-full overflow-y-auto overscroll-contain">
          <Markdown text={summary} />
        </div>
        <Button
          type="button"
          size="sm"
          disabled={confirm.isPending}
          onClick={() => confirm.mutate(requestId(threadId))}
        >
          {confirm.isPending ? <Spinner data-icon="inline-start" /> : null}
          Confirm feature complete
        </Button>
      </div>
    </section>
  );
}
