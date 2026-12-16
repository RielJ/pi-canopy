import { useActiveProjectId } from "@/features/projects/active-project";
import { contractRequest } from "@/lib/api/client";
import type { CreateRootRequest } from "@pi-canopy/shared/contract/tree/tree-requests";
import type { ChatRow } from "@pi-canopy/shared/contract/threads/chat-list";
import { apiRequest } from "@/lib/api/client";
import type { ChatListItem } from "@pi-canopy/shared/api/views";
import { useGraphSubscription } from "@/features/sync/sync-provider";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import throttle from "throttleit";

/**
 * One project's thread list (FR-P4); `null` is every project. Partial matching on
 * `["threads", { archived }]` finds the list in every project.
 */
export const threadsQueryKey = (projectId: string | undefined, archived: boolean) =>
  ["threads", { archived, projectId: projectId ?? null }] as const;

/** The detail list (`useThreadDetails`), kept apart from the chat rows under `["threads"]`. */
const threadDetailsQueryKey = (projectId: string | undefined, archived: boolean) =>
  ["threads", "detail", { archived, projectId: projectId ?? null }] as const;

/**
 * Writes the server's updated row into every cached thread list, so chips change at once. A
 * `ChatRow` carries fewer fields than a cached detail item (no settings, no suggested tags): its
 * fields replace the item's and the rest stay until the list refetches. A tag the row now holds
 * leaves `suggestedTags`.
 */
export function storeThreadRow(queryClient: QueryClient, row: ChatRow) {
  // Only the list keys, in every project: `["threads", id, "files", …]` holds file bodies. The
  // caches hold the raw bodies; `useThreads` sorts in `select`.
  for (const archived of [false, true]) {
    queryClient.setQueriesData<{ chats: ChatRow[] }>(
      { queryKey: ["threads", { archived }] },
      (data) =>
        data === undefined
          ? undefined
          : { ...data, chats: data.chats.map((item) => (item.id === row.id ? row : item)) },
    );
    queryClient.setQueriesData<{ threads: ChatListItem[] }>(
      { queryKey: ["threads", "detail", { archived }] },
      (data) =>
        data === undefined
          ? undefined
          : {
              ...data,
              threads: data.threads.map((item) =>
                item.id === row.id
                  ? {
                      ...item,
                      ...row,
                      suggestedTags: item.suggestedTags?.filter((tag) => !row.tags.includes(tag)),
                    }
                  : item,
              ),
            },
    );
  }
}

/** FR-33: newest activity first. The server sorts too; this keeps the order if it ever doesn't. */
function byLastActivity(threads: ChatRow[]): ChatRow[] {
  return threads.toSorted((a, b) => b.lastActivityAt - a.lastActivityAt);
}

/**
 * The active project's thread list (every project's outside `/p/$projectId`). `pollWhile` refetches every {@link POLL_MS} while it holds for the latest list,
 * for a page waiting on a server-side change no socket message announces (a side quest's brief).
 */
export function useThreads(
  archived: boolean,
  {
    pollWhile,
    enabled = true,
  }: { pollWhile?: (threads: readonly ChatRow[]) => boolean; enabled?: boolean } = {},
) {
  const projectId = useActiveProjectId();
  return useQuery({
    queryKey: threadsQueryKey(projectId, archived),
    enabled,
    queryFn: ({ signal }) =>
      contractRequest("listChats", {
        query: {
          ...(archived ? { archived: "true" } : {}),
          ...(projectId === undefined ? {} : { projectId }),
        },
        signal,
      }),
    select: (data) => byLastActivity(data.chats),
    refetchInterval: (query) => {
      const threads = query.state.data?.chats;
      return pollWhile !== undefined && threads !== undefined && pollWhile(threads)
        ? POLL_MS
        : false;
    },
  });
}

const POLL_MS = 2_000;

/**
 * The thread list with the fields a `ChatRow` leaves out (settings, brief, driver, suggested tags),
 * for the chat header and the improve and run-settings views. It stays on `listThreads` until the
 * header (`threadHeader`) and the composer's run settings move to the contract.
 */
export function useThreadDetails(
  archived: boolean,
  {
    pollWhile,
    enabled = true,
  }: { pollWhile?: (threads: readonly ChatListItem[]) => boolean; enabled?: boolean } = {},
) {
  const projectId = useActiveProjectId();
  return useQuery({
    queryKey: threadDetailsQueryKey(projectId, archived),
    enabled,
    queryFn: ({ signal }) =>
      apiRequest("listThreads", {
        query: {
          ...(archived ? { archived: "true" } : {}),
          ...(projectId === undefined ? {} : { projectId }),
        },
        signal,
      }),
    select: (data) => data.threads.toSorted((a, b) => b.lastActivityAt - a.lastActivityAt),
    refetchInterval: (query) => {
      const threads = query.state.data?.threads;
      return pollWhile !== undefined && threads !== undefined && pollWhile(threads)
        ? POLL_MS
        : false;
    },
  });
}

/** The client adds the `requestId`; a caller that retries passes the one it reuses. */
export type CreateRootInput = Omit<CreateRootRequest, "requestId"> & {
  readonly requestId?: string;
};

export function useCreateRoot() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ requestId, ...body }: CreateRootInput) =>
      contractRequest("createTree", { body, requestId }),
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: ["threads"] }),
        queryClient.invalidateQueries({ queryKey: ["roots"] }),
        queryClient.invalidateQueries({ queryKey: ["tracker"] }),
      ]),
  });
}

/** At most one Chats refetch per this many ms while graph patches keep arriving. */
export const CHAT_ROWS_REFETCH_MS = 250;

const chatRowsQueryKey = ({
  projectId,
  rootId,
  archived,
}: {
  projectId: string | undefined;
  rootId: string | undefined;
  archived: boolean;
}) => ["tracker", { projectId: projectId ?? null, rootId: rootId ?? null, archived }] as const;

/**
 * The Chats list: `GET /chats` for one root or every root of the active project (W11.1, FR-P4). The rows are server-computed (short ids,
 * archived ancestors), so the query refetches when the graph topic for the same scope applies a
 * `graph.patch` (a status, title, tag or dependency change), at most once per
 * {@link CHAT_ROWS_REFETCH_MS}.
 */
export function useChatRows({ rootId, archived }: { rootId?: string; archived: boolean }) {
  const queryClient = useQueryClient();
  const projectId = useActiveProjectId();
  const graph = useGraphSubscription(rootId);
  useEffect(() => {
    // A streaming run sends a patch per message, and each refetch cancels the one before it.
    // The first patch of a burst refetches at once and the last one is always followed by one.
    const refetch = throttle(
      () => void queryClient.invalidateQueries({ queryKey: ["tracker"] }),
      CHAT_ROWS_REFETCH_MS,
    );
    return graph.store.subscribe((next, prev) => {
      if (next.nodes === prev.nodes && next.edges === prev.edges) return;
      refetch();
    });
  }, [graph, queryClient]);
  return useQuery({
    queryKey: chatRowsQueryKey({ projectId, rootId, archived }),
    queryFn: ({ signal }) =>
      contractRequest("listChats", {
        query: {
          ...(projectId === undefined ? {} : { projectId }),
          ...(rootId === undefined ? {} : { rootId }),
          ...(archived ? { archived: "true" } : {}),
        },
        signal,
      }),
    select: (data) => data.chats,
  });
}
