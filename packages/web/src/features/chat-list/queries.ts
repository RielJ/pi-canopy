import { useActiveProjectId } from "@/features/projects/active-project";
import { apiRequest } from "@/lib/api/client";
import type { CreateRootRequest } from "@pi-canopy/shared/api/endpoints";
import type { ChatListItem } from "@pi-canopy/shared/api/views";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

/**
 * One project's thread list (FR-P4); `null` is every project. Partial matching on
 * `["threads", { archived }]` finds the list in every project.
 */
export const threadsQueryKey = (projectId: string | undefined, archived: boolean) =>
  ["threads", { archived, projectId: projectId ?? null }] as const;

/** FR-33: newest activity first. The server sorts too; this keeps the order if it ever doesn't. */
function byLastActivity(threads: ChatListItem[]): ChatListItem[] {
  return threads.toSorted((a, b) => b.lastActivityAt - a.lastActivityAt);
}

/**
 * The active project's thread list (every project's outside `/p/$projectId`). `pollWhile` refetches every {@link POLL_MS} while it holds for the latest list,
 * for a page waiting on a server-side change no socket message announces (a side quest's brief).
 */
export function useThreads(
  archived: boolean,
  { pollWhile }: { pollWhile?: (threads: readonly ChatListItem[]) => boolean } = {},
) {
  const projectId = useActiveProjectId();
  return useQuery({
    queryKey: threadsQueryKey(projectId, archived),
    queryFn: ({ signal }) =>
      apiRequest("listThreads", {
        query: {
          ...(archived ? { archived: "true" } : {}),
          ...(projectId === undefined ? {} : { projectId }),
        },
        signal,
      }),
    select: (data) => byLastActivity(data.threads),
    refetchInterval: (query) => {
      const threads = query.state.data?.threads;
      return pollWhile !== undefined && threads !== undefined && pollWhile(threads)
        ? POLL_MS
        : false;
    },
  });
}

const POLL_MS = 2_000;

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
