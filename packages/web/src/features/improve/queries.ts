import { useActiveProjectId } from "@/features/projects/active-project";
import { useGraphState, useGraphSubscription } from "@/features/sync/sync-provider";
import { rootsQueryKey } from "@/features/threads/queries";
import { contractRequest } from "@/lib/api/client";
import type { StartProjectImproveRequest } from "@pi-canopy/shared/contract/grow/grow";
import type { TreeSummary } from "@pi-canopy/shared/contract/tree/tree";
import type { TreeNode } from "@pi-canopy/shared/contract/tree/tree";
import type { ChatRow } from "@pi-canopy/shared/contract/threads/chat-list";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

/**
 * The project's Improve root (FR-I1): the `system: "improve"` row of `GET /roots?projectId=`.
 * Null before the project's first Start. A root that names another project is skipped.
 */
export function findImproveRoot<Tree extends Pick<TreeSummary, "system" | "projectId">>(
  roots: readonly Tree[],
  projectId: string | undefined,
): Tree | null {
  return (
    roots.find(
      (root) =>
        root.system === "improve" &&
        (root.projectId === undefined || projectId === undefined || root.projectId === projectId),
    ) ?? null
  );
}

/**
 * The active project's Improve root id, from the roots query the nav already holds (same key and
 * fetch as `useRoots`): `data` is the id, or null before the first Start.
 */
export function useImproveRoot() {
  const projectId = useActiveProjectId();
  return useQuery({
    queryKey: rootsQueryKey(projectId),
    queryFn: ({ signal }) =>
      contractRequest("listTrees", {
        query: projectId === undefined ? {} : { projectId },
        signal,
      }),
    select: (data) => findImproveRoot(data.trees, projectId)?.id ?? null,
  });
}

/**
 * The Grow threads: the Improve root's chat-list rows, newest activity first. Kept live like
 * Chats: a `graph.patch` on the root's graph topic (a status, title or mode change)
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
      contractRequest("listChats", { query: { rootId: rootId ?? NO_ROOT }, signal }),
    enabled: rootId != null,
    select: (data) => orderImproveThreads(data.chats),
  });
}

/** A placeholder root id for the disabled query and the unused subscription before a root exists. */
const NO_ROOT = "improve:none";

/** Under `["threads"]`, so every mutation that invalidates the thread lists refreshes this one. */
const improveThreadsKey = (rootId: string) =>
  ["threads", { archived: false, rootId, improve: true }] as const;

/** Done and Dropped go after the rest (W13.3). */
export function isSettled(thread: Pick<ChatRow, "status">): boolean {
  return thread.status.kind === "done" || thread.status.kind === "dropped";
}

/**
 * W13.3 order: open threads first, then Done and Dropped, each newest activity first. The Improve
 * root's HEAD is the container the server makes, not a requested change, so it is left out.
 */
export function orderImproveThreads(threads: readonly ChatRow[]): ChatRow[] {
  return threads
    .filter((thread) => thread.kind !== "head")
    .toSorted(
      (a, b) => Number(isSettled(a)) - Number(isSettled(b)) || b.lastActivityAt - a.lastActivityAt,
    );
}

/** W13.5: Running (building, discussing, completing), Queued, or Needs you. */
export function countsForImproveBadge(thread: Pick<ChatRow, "status">): boolean {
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

/**
 * The badge count over graph nodes: the Improve root's live non-HEAD threads that count, the rows
 * the Improve page lists. A thread archived itself or under an archived or closed driver
 * (`archivedInTree`, spec §3) is put away and does not count.
 */
export function improveBadgeCount(
  nodes: ReadonlyMap<string, TreeNode>,
  rootId: string | null | undefined,
): number {
  if (rootId == null) return 0;
  let count = 0;
  for (const node of nodes.values()) {
    if (node.rootId !== rootId || node.kind === "head" || node.archived || node.archivedInTree)
      continue;
    if (countsForImproveBadge(node)) count += 1;
  }
  return count;
}

/**
 * The nav badge (W13.5): Grow threads that are running, queued or need the user. Counted from
 * the all-roots graph topic the shell already holds for the Next badge, so it adds no socket
 * subscription and no thread-list fetch; the project's roots query (cached, shared with the nav)
 * names the root. The selector returns a number, so the shell re-renders only when it changes.
 */
export function useImproveBadgeCount(): number {
  const rootId = useImproveRoot().data;
  const graph = useGraphSubscription(undefined);
  return useGraphState(graph, (state) => improveBadgeCount(state.nodes, rootId));
}

/** The client adds the `requestId`; callers that retry pass the one they reuse. */
type WithRequestId<T> = Omit<T, "requestId"> & { readonly requestId?: string };

export type StartImproveInput = WithRequestId<StartProjectImproveRequest>;

/** `POST /projects/:id/improve` (FR-I1, FR-I2): starts a Discuss driver in the project. */
export function useStartImprove(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ requestId, ...body }: StartImproveInput) =>
      contractRequest("startProjectImprove", { params: { id: projectId }, body, requestId }),
    // The first Start creates the Improve root, so the roots list gains it.
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: ["roots"] }),
        queryClient.invalidateQueries({ queryKey: ["threads"] }),
      ]),
  });
}
