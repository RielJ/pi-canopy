import type { NextRow } from "@pi-canopy/shared/sync/next-rows";
import type { TreePatchMessage, TreesPatchMessage } from "@pi-canopy/shared/sync/sync";
import type { TreeEdge, TreeNode, TreeSummary } from "@pi-canopy/shared/tree/tree";
import { createStore, type StoreApi } from "zustand/vanilla";

export type GraphState = {
  /** Nodes by id. A node object keeps its identity until its fields change. */
  readonly nodes: ReadonlyMap<string, TreeNode>;
  readonly edges: ReadonlyMap<string, TreeEdge>;
  /** The trees (roots) in scope, from `trees.patch`; empty until one arrives. */
  readonly trees: ReadonlyMap<string, TreeSummary>;
  /**
   * Bumps when a node or edge is added or removed or a node gets another place, never on another
   * field change (a status update).
   * The canvas reruns layout only when this changes (spec §6.7).
   */
  readonly topology: number;
  /** True once the first `tree.patch` with `reset: true` arrived. */
  readonly loaded: boolean;
  /** A protocol or subscription error for this topic, readable as is. */
  readonly error: string | undefined;
  /** The latest `next.rows` for this topic's scope (W11.2), sorted by the server; empty until one. */
  readonly nextRows: readonly NextRow[];
};

export type GraphSync = {
  /** The topic's `rootId`; undefined is the all-roots graph. */
  readonly rootId: string | undefined;
  /**
   * The all-roots graph's project (FR-P4): every root of that project. Always undefined for a
   * one-root graph, whose root already names its project.
   */
  readonly projectId: string | undefined;
  /** `graphKey(rootId, projectId)`. */
  readonly key: string;
  readonly store: StoreApi<GraphState>;
  /** Take a `tree.patch`: `reset` replaces everything, otherwise upserts then removes. */
  applyPatch(patch: TreePatchMessage): void;
  /** Take a `trees.patch`: `reset` replaces the tree list, otherwise upserts then removes. */
  applyTrees(patch: TreesPatchMessage): void;
  /** Take a `next.rows`: its rows replace the previous list. */
  applyNextRows(rows: readonly NextRow[]): void;
  fail(message: string): void;
};

/** One empty list, so selectors on a topic without Next rows keep a stable reference. */
const NO_NEXT_ROWS: readonly NextRow[] = [];

/**
 * The map key for a graph topic. A one-root topic ignores `projectId`. The unscoped all-roots
 * graph (`""`) cannot collide with a root or project id (min 1 char).
 */
export function graphKey(rootId: string | undefined, projectId?: string): string {
  if (rootId !== undefined) return `root:${rootId}`;
  return projectId === undefined ? "" : `project:${projectId}`;
}

/**
 * Same fields, same values. Both sides come out of the same zod schema, so key order matches and
 * the serialized forms compare equal exactly when the values do (the server diffs the same way).
 */
function sameNode(a: TreeNode, b: TreeNode): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function sameTree(a: TreeSummary, b: TreeSummary): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function sameEdge(a: TreeEdge, b: TreeEdge): boolean {
  return (
    a.kind === b.kind &&
    a.source === b.source &&
    a.target === b.target &&
    a.need === b.need &&
    a.handOver === b.handOver
  );
}

/**
 * Put `next` in `into`, reusing the previous object when nothing changed so a node component
 * subscribed by id does not rerender. Returns whether the id set grew.
 */
function upsert<T extends { id: string }>(
  into: Map<string, T>,
  previous: ReadonlyMap<string, T>,
  next: T,
  same: (a: T, b: T) => boolean,
): boolean {
  const old = previous.get(next.id);
  into.set(next.id, old !== undefined && same(old, next) ? old : next);
  return old === undefined;
}

/** The same ids holding the same objects. `upsert` reuses an unchanged object, so `===` is enough. */
function sameEntries<T>(a: ReadonlyMap<string, T>, b: ReadonlyMap<string, T>): boolean {
  if (a.size !== b.size) return false;
  for (const [id, value] of a) if (b.get(id) !== value) return false;
  return true;
}

export function createGraphSync(rootId: string | undefined, projectId?: string): GraphSync {
  const store = createStore<GraphState>()(() => ({
    nodes: new Map(),
    edges: new Map(),
    trees: new Map(),
    topology: 0,
    loaded: false,
    error: undefined,
    nextRows: NO_NEXT_ROWS,
  }));

  return {
    rootId,
    projectId: rootId === undefined ? projectId : undefined,
    key: graphKey(rootId, projectId),
    store,
    applyPatch(patch) {
      const state = store.getState();
      const nodes = new Map(patch.reset ? [] : state.nodes);
      const edges = new Map(patch.reset ? [] : state.edges);
      let changedShape = false;
      for (const node of patch.upsertNodes) {
        if (upsert(nodes, state.nodes, node, sameNode)) changedShape = true;
      }
      for (const edge of patch.upsertEdges) {
        if (upsert(edges, state.edges, edge, sameEdge)) changedShape = true;
      }
      for (const id of patch.removeNodeIds) if (nodes.delete(id)) changedShape = true;
      for (const id of patch.removeEdgeIds) if (edges.delete(id)) changedShape = true;
      if (patch.reset) {
        const sameIds = (a: ReadonlyMap<string, unknown>, b: ReadonlyMap<string, unknown>) =>
          a.size === b.size && [...a.keys()].every((id) => b.has(id));
        changedShape = !sameIds(nodes, state.nodes) || !sameIds(edges, state.edges);
      }
      for (const { id, afterId } of patch.upsertNodes) {
        const old = state.nodes.get(id);
        if (old !== undefined && old.afterId !== afterId) changedShape = true;
      }
      // A map that ends up with the objects it had keeps its identity, so what reads the whole
      // map (the Chats refetch, crumbs, changed-file counts) does not rerun for the other map's
      // change, nor for a patch that repeats what the store holds (the reset after a reconnect).
      const sameNodes = sameEntries(nodes, state.nodes);
      const sameEdges = sameEntries(edges, state.edges);
      if (sameNodes && sameEdges && state.loaded && state.error === undefined) return;
      store.setState({
        nodes: sameNodes ? state.nodes : nodes,
        edges: sameEdges ? state.edges : edges,
        topology: changedShape || !state.loaded ? state.topology + 1 : state.topology,
        loaded: true,
        error: undefined,
      });
    },
    applyTrees(patch) {
      const state = store.getState();
      const trees = new Map(patch.reset ? [] : state.trees);
      for (const tree of patch.upsert) upsert(trees, state.trees, tree, sameTree);
      for (const id of patch.remove) trees.delete(id);
      if (sameEntries(trees, state.trees)) return;
      store.setState({ trees });
    },
    applyNextRows(rows) {
      store.setState({ nextRows: rows.length === 0 ? NO_NEXT_ROWS : rows });
    },
    fail(message) {
      store.setState({ error: message });
    },
  };
}
