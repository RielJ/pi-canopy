import { storeThreadRow } from "@/features/chat-list/queries";
import { contractRequest } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/errors";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

/** A tag edit: the new list, or one suggestion to accept or dismiss. */
export type TagEdit =
  | { readonly kind: "set"; readonly tags: readonly string[] }
  | { readonly kind: "accept"; readonly tag: string }
  | { readonly kind: "dismiss"; readonly tag: string };

const FAILED: Record<TagEdit["kind"], string> = {
  set: "Couldn't save the tags",
  accept: "Couldn't add the tag",
  dismiss: "Couldn't dismiss the tag",
};

/**
 * FR-11a tag edits on one thread: `set` is `PATCH /threads/:id { tags }`; `accept` and `dismiss`
 * are `POST /threads/:id/tags/{accept,dismiss} { tag }`. Each answers with the updated row, which
 * goes into the thread list cache before the list refetches.
 */
export function useTagEdit(threadId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ["tags", threadId],
    mutationFn: async ({ edit, requestId }: { edit: TagEdit; requestId: string }) => {
      const params = { id: threadId };
      switch (edit.kind) {
        case "set":
          return contractRequest("patchThread", {
            params,
            body: { tags: [...edit.tags] },
            requestId,
          });
        case "accept":
          return contractRequest("acceptTag", { params, body: { tag: edit.tag }, requestId });
        case "dismiss":
          return contractRequest("dismissTag", { params, body: { tag: edit.tag }, requestId });
      }
    },
    onSuccess: ({ thread }) => {
      storeThreadRow(queryClient, thread);
      return queryClient.invalidateQueries({ queryKey: ["threads"] });
    },
    onError: (error, { edit }) =>
      toast.error(FAILED[edit.kind], { description: errorMessage(error) }),
  });
}
