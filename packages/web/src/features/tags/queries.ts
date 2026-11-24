import { apiRequest } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/errors";
import type { ChatListItem } from "@pi-canopy/shared/api/views";
import { useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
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

/** Writes the server's updated row into every cached thread list, so chips change at once. */
function storeRow(queryClient: QueryClient, row: ChatListItem) {
  // Only the list keys, in every project (`threadsQueryKey`): `["threads", id, "files", …]` holds
  // file bodies. The cache holds the raw `listThreads` body; `useThreads` sorts it in `select`.
  for (const archived of [false, true]) {
    queryClient.setQueriesData<{ threads: ChatListItem[] }>(
      { queryKey: ["threads", { archived }] },
      (data) =>
        data === undefined
          ? undefined
          : { ...data, threads: data.threads.map((item) => (item.id === row.id ? row : item)) },
    );
  }
}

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
          return apiRequest("patchThread", { params, body: { tags: [...edit.tags] }, requestId });
        case "accept":
          return apiRequest("acceptTag", { params, body: { tag: edit.tag }, requestId });
        case "dismiss":
          return apiRequest("dismissTag", { params, body: { tag: edit.tag }, requestId });
      }
    },
    onSuccess: ({ thread }) => {
      storeRow(queryClient, thread);
      return queryClient.invalidateQueries({ queryKey: ["threads"] });
    },
    onError: (error, { edit }) =>
      toast.error(FAILED[edit.kind], { description: errorMessage(error) }),
  });
}
