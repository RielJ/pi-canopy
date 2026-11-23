import type { GraphEdge, GraphNode } from "@pi-canopy/shared";

/** The fork group siblings of a thread (W10.2), with how many of them are Done. */
export type Siblings = {
  readonly nodes: readonly GraphNode[];
  readonly done: number;
};

/**
 * The other branches of the thread's fork group, in graph order (W10.2). A HEAD, or any thread
 * outside a fork group, has none.
 */
export function siblingsOf(nodes: ReadonlyMap<string, GraphNode>, threadId: string): Siblings {
  const groupId = nodes.get(threadId)?.forkGroupId ?? null;
  if (groupId === null) return { nodes: [], done: 0 };
  const siblings: GraphNode[] = [];
  let done = 0;
  for (const node of nodes.values()) {
    if (node.id === threadId || node.forkGroupId !== groupId) continue;
    siblings.push(node);
    if (node.status.kind === "done") done += 1;
  }
  return { nodes: siblings, done };
}

/**
 * The threads this one waits on (FR-11), from the graph's `dependency` edges (dependency →
 * dependent). A dependency the topic doesn't list (not loaded, or deleted) is left out.
 */
export function waitsOnOf(
  nodes: ReadonlyMap<string, GraphNode>,
  edges: ReadonlyMap<string, GraphEdge>,
  threadId: string,
): GraphNode[] {
  const waitsOn: GraphNode[] = [];
  for (const edge of edges.values()) {
    if (edge.kind !== "dependency" || edge.target !== threadId) continue;
    const node = nodes.get(edge.source);
    if (node !== undefined) waitsOn.push(node);
  }
  return waitsOn;
}
