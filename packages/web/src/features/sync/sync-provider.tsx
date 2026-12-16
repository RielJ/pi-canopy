import { markSignedOut } from "@/features/auth/session";
import { useActiveProjectId } from "@/features/projects/active-project";
import { applyProjectsNeedsYou } from "@/features/projects/queries";
import { useQueryClient } from "@tanstack/react-query";
import { createContext, use, useEffect, useState, type ReactNode } from "react";
import { useStore } from "zustand";
import {
  createSyncClient,
  defaultSyncUrl,
  type SyncClient,
  type SyncClientOptions,
  type SyncState,
} from "./sync-client";
import type { PlanView } from "@pi-canopy/shared/contract/plans/plan-view";
import type { NextRow } from "@pi-canopy/shared/contract/sync/next-rows";
import type { TreeEdge, TreeNode } from "@pi-canopy/shared/contract/tree/tree";
import type { ForkGroupView } from "@pi-canopy/shared/contract/cards/fork-group";
import type { GraphState, GraphSync } from "./graph-store";
import type { ThreadSync } from "./thread-store";

const SyncContext = createContext<SyncClient | null>(null);

/**
 * Owns the tab's one sync socket while signed in. A 4401/4403 close forgets the session, so
 * `AuthGate` shows the pair screen (spec §5.5).
 */
export function SyncProvider({
  children,
  options,
}: {
  children: ReactNode;
  /** Overrides for tests; read once. */
  options?: Partial<SyncClientOptions>;
}) {
  const queryClient = useQueryClient();
  const [client] = useState(() =>
    createSyncClient({
      url: defaultSyncUrl,
      onAuthLost: () => markSignedOut(queryClient),
      onProjectsNeedsYou: (projects) => applyProjectsNeedsYou(queryClient, projects),
      ...options,
    }),
  );

  useEffect(() => {
    client.connect();
    return () => client.close();
  }, [client]);

  return <SyncContext value={client}>{children}</SyncContext>;
}

/** The tab's sync client, for code that subscribes outside render (a mutation's callback). */
export function useSyncClient(): SyncClient {
  const client = use(SyncContext);
  if (client === null) throw new Error("useSyncClient needs a <SyncProvider>");
  return client;
}

/** The socket's status (for a "reconnecting" or "live updates stopped" line). */
export function useSyncStatus(): SyncState {
  const client = useSyncClient();
  return useStore(client.state);
}

/** The thread's store; its topic is subscribed while a component using this is mounted. */
export function useThreadSync(threadId: string): ThreadSync {
  const client = useSyncClient();
  const sync = client.thread(threadId);
  useEffect(() => client.retain(sync), [client, sync]);
  return sync;
}

/** The thread's latest fork groups (`thread.forks`); empty until the first message. Subscribes. */
export function useThreadForks(threadId: string): readonly ForkGroupView[] {
  const sync = useThreadSync(threadId);
  return useStore(sync.store, (state) => state.forks);
}

/** The thread's plans (`thread.plans`, W12) in creation order; empty until the first message. Subscribes. */
export function useThreadPlans(threadId: string): readonly PlanView[] {
  const sync = useThreadSync(threadId);
  return useStore(sync.store, (state) => state.plans);
}

/**
 * The Next rows (W11.2) for one root, or every root of the active project when `rootId` is
 * undefined, from `next.rows` on
 * the graph topic. Subscribes that topic while mounted. Empty until the first message; the nav
 * badge is `rows.length`.
 */
export function useNextRows(rootId?: string): readonly NextRow[] {
  const graph = useGraphSubscription(rootId);
  return useStore(graph.store, (state) => state.nextRows);
}

/**
 * The graph topic for one root, or every root of the active project (FR-P4) when `rootId` is
 * undefined, subscribed while a component using this is mounted. Read it with the selector hooks
 * below, not as a whole.
 */
export function useGraphSubscription(rootId: string | undefined): GraphSync {
  const client = useSyncClient();
  const projectId = useActiveProjectId();
  const graph = client.graph(rootId, projectId);
  useEffect(() => client.retainGraph(graph), [client, graph]);
  return graph;
}

/** One node by id; rerenders only when that node changes (spec §6.7). */
export function useGraphNode(graph: GraphSync, id: string): TreeNode | undefined {
  return useStore(graph.store, (state) => state.nodes.get(id));
}

/** One edge by id; rerenders only when that edge changes. */
export function useGraphEdge(graph: GraphSync, id: string): TreeEdge | undefined {
  return useStore(graph.store, (state) => state.edges.get(id));
}

/** Any slice of the graph state, such as `topology` for layout or `loaded`. */
export function useGraphState<T>(graph: GraphSync, select: (state: GraphState) => T): T {
  return useStore(graph.store, select);
}
