import type { GraphEdge, GraphNode, GraphPatchMessage } from "@pi-canopy/shared";

/** A graph node with defaults; override what the test or mock cares about. */
export function graphNode(id: string, overrides: Partial<GraphNode> = {}): GraphNode {
  return {
    id,
    rootId: "r1",
    parentId: null,
    forkGroupId: null,
    kind: "head",
    label: "HEAD",
    title: `Thread ${id}`,
    mode: "discuss",
    lifecycle: "active",
    archived: false,
    status: { kind: "idle" },
    modelShortName: "opus",
    unblocks: 0,
    lastActivityAt: 1_700_000_000_000,
    ...overrides,
  };
}

export function graphEdge(kind: GraphEdge["kind"], source: string, target: string): GraphEdge {
  return { id: `${kind}:${source}:${target}`, kind, source, target };
}

/** A `graph.patch` frame; empty lists unless given. */
export function graphPatch(patch: Partial<Omit<GraphPatchMessage, "type">>): GraphPatchMessage {
  return {
    type: "graph.patch",
    reset: false,
    upsertNodes: [],
    removeNodeIds: [],
    upsertEdges: [],
    removeEdgeIds: [],
    ...patch,
  };
}
