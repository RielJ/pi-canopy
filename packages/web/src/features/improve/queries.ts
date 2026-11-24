import { useGraphState, useGraphSubscription } from "@/features/sync/sync-provider";
import { apiRequest } from "@/lib/api/client";
import type { ImproveConfigRequest, StartImproveRequest } from "@pi-canopy/shared/api/endpoints";
import type { ChatListItem, GraphNode } from "@pi-canopy/shared/api/views";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

export const improveQueryKey = ["improve"] as const;

/** `GET /improve` (W13): the saved repo path and the Improve root, once one exists. */
export function useImprove() {
  return useQuery({
    queryKey: improveQueryKey,
    queryFn: ({ signal }) => apiRequest("improveState", { signal }),
  });
}

/**
 * The Improve threads: the Improve root's chat-list rows, newest activity first. Kept live like
 * the Tracker: a `graph.patch` on the root's graph topic (a status, title or mode change)
 * refetches. Disabled until the Improve root exists.
 */
export function useImproveThreads(rootId: string | null | undefined) {
  const queryClient = useQueryClient();
  // Before the root exists, the all-roots topic: the nav already holds it, so nothing new subscribes.
  const graph = useGraphSubscription(rootId ?? undefined);
  useEffect(() => {
    if (rootId == null) return;
    return graph.store.subscribe((next, prev) => {
      if (next.nodes === prev.nodes && next.edges === prev.edges) return;
      void queryClient.invalidateQueries({ queryKey: improveThreadsKey(rootId) });
    });
  }, [graph, queryClient, rootId]);
  return useQuery({
    queryKey: improveThreadsKey(rootId ?? NO_ROOT),
    queryFn: ({ signal }) =>
      apiRequest("listThreads", { query: { rootId: rootId ?? NO_ROOT }, signal }),
    enabled: rootId != null,
    select: (data) => orderImproveThreads(data.threads),
  });
}

/** A placeholder root id for the disabled query and the unused subscription before a root exists. */
const NO_ROOT = "improve:none";

/** Under `["threads"]`, so every mutation that invalidates the thread lists refreshes this one. */
const improveThreadsKey = (rootId: string) =>
  ["threads", { archived: false, rootId, improve: true }] as const;

/** Done and Dropped go after the rest (W13.3). */
export function isSettled(thread: ChatListItem): boolean {
  return thread.status.kind === "done" || thread.status.kind === "dropped";
}

/**
 * W13.3 order: open threads first, then Done and Dropped, each newest activity first. The Improve
 * root's HEAD is the container the server makes, not a requested change, so it is left out.
 */
export function orderImproveThreads(threads: readonly ChatListItem[]): ChatListItem[] {
  return threads
    .filter((thread) => thread.kind !== "head")
    .toSorted(
      (a, b) => Number(isSettled(a)) - Number(isSettled(b)) || b.lastActivityAt - a.lastActivityAt,
    );
}

/** W13.5: Running (building, discussing, completing), Queued, or Needs you. */
export function countsForImproveBadge(thread: Pick<ChatListItem, "status">): boolean {
  switch (thread.status.kind) {
    case "building":
    case "discussing":
    case "completing":
    case "queued":
    case "needs_you":
      return true;
    default:
      return false;
  }
}

/** The badge count over graph nodes: the Improve root's live, unarchived non-HEAD threads that count. */
export function improveBadgeCount(
  nodes: ReadonlyMap<string, GraphNode>,
  rootId: string | null | undefined,
): number {
  if (rootId == null) return 0;
  let count = 0;
  for (const node of nodes.values()) {
    if (node.rootId !== rootId || node.kind === "head" || node.archived) continue;
    if (countsForImproveBadge(node)) count += 1;
  }
  return count;
}

/**
 * The nav badge (W13.5): Improve threads that are running, queued or need the user. Counted from
 * the all-roots graph topic the shell already holds for the Next badge, so it adds no socket
 * subscription and no thread-list fetch; `GET /improve` (cached, shared with the Improve page)
 * names the root. The selector returns a number, so the shell re-renders only when it changes.
 */
export function useImproveBadgeCount(): number {
  const rootId = useImprove().data?.rootId;
  const graph = useGraphSubscription(undefined);
  return useGraphState(graph, (state) => improveBadgeCount(state.nodes, rootId));
}

/** The client adds the `requestId`; callers that retry pass the one they reuse. */
type WithRequestId<T> = Omit<T, "requestId"> & { readonly requestId?: string };

export function useSetImproveConfig() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ requestId, ...body }: WithRequestId<ImproveConfigRequest>) =>
      apiRequest("improveConfig", { body, requestId }),
    onSuccess: (state) => queryClient.setQueryData(improveQueryKey, state),
  });
}

export type StartImproveInput = WithRequestId<StartImproveRequest>;

export function useStartImprove() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ requestId, ...body }: StartImproveInput) =>
      apiRequest("startImprove", { body, requestId }),
    // The first Start creates the Improve root, so `GET /improve` gains a `rootId`.
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: improveQueryKey }),
        queryClient.invalidateQueries({ queryKey: ["threads"] }),
      ]),
  });
}
