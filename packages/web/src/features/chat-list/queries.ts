import { apiRequest } from "@/lib/api";
import type { ChatListItem, CreateRootRequest } from "@pi-canopy/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

export const threadsQueryKey = (archived: boolean) => ["threads", { archived }] as const;

/** FR-33: newest activity first. The server sorts too; this keeps the order if it ever doesn't. */
function byLastActivity(threads: ChatListItem[]): ChatListItem[] {
  return threads.toSorted((a, b) => b.lastActivityAt - a.lastActivityAt);
}

export function useThreads(archived: boolean) {
  return useQuery({
    queryKey: threadsQueryKey(archived),
    queryFn: ({ signal }) =>
      apiRequest("listThreads", { query: archived ? { archived: "true" } : {}, signal }),
    select: (data) => byLastActivity(data.threads),
  });
}

export type CreateRootInput = Omit<CreateRootRequest, "requestId">;

export function useCreateRoot() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateRootInput) => apiRequest("createRoot", { body }),
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: ["threads"] }),
        queryClient.invalidateQueries({ queryKey: ["roots"] }),
      ]),
  });
}
