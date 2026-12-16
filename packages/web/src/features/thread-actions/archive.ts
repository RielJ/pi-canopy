import { storeThreadRow } from "@/features/chat-list/queries";
import { contractRequest } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/errors";
import { useRequestId } from "@/lib/use-request-id";
import { useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

/** The thread to archive or bring back. */
export type ArchiveTarget = { readonly id: string };

type ArchiveInput = { readonly id: string; readonly archived: boolean; readonly requestId: string };

/**
 * `PATCH /threads/:id { archived }`. The row lands in the list cache at once; the thread lists,
 * the chat rows (`tracker`) and the root picker refetch, since an archived root leaves All roots.
 */
async function setArchived(queryClient: QueryClient, input: ArchiveInput): Promise<void> {
  const { thread } = await contractRequest("patchThread", {
    params: { id: input.id },
    body: { archived: input.archived },
    requestId: input.requestId,
  });
  storeThreadRow(queryClient, thread);
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ["threads"] }),
    queryClient.invalidateQueries({ queryKey: ["roots"] }),
    queryClient.invalidateQueries({ queryKey: ["tracker"] }),
  ]);
}

function failed(archived: boolean) {
  return (error: unknown) =>
    toast.error(archived ? "Couldn't archive the chat" : "Couldn't unarchive the chat", {
      description: errorMessage(error),
    });
}

/**
 * Archive or unarchive a thread (FR-12a), from any menu that offers it: the header title, ⋯ Thread
 * actions, a chat-list row and a graph card. Archiving toasts with Undo. The toast lives in the
 * mutation's own options, not in `mutate`'s, so it still shows after a context menu unmounts.
 */
export function useArchiveThread(): (target: ArchiveTarget, archived: boolean) => void {
  const queryClient = useQueryClient();
  const requestId = useRequestId();
  const patch = useMutation({
    mutationKey: ["thread-archive"],
    mutationFn: (input: ArchiveInput) => setArchived(queryClient, input),
    onSuccess: (_done, { id, archived }) => {
      if (!archived) return;
      toast.success("Chat archived", {
        action: {
          label: "Undo",
          onClick: () =>
            void setArchived(queryClient, {
              id,
              archived: false,
              requestId: crypto.randomUUID(),
            }).catch(failed(false)),
        },
      });
    },
    onError: (error, { archived }) => failed(archived)(error),
  });
  return ({ id }, archived) =>
    patch.mutate({ id, archived, requestId: requestId({ id, archived }) });
}
