import type { TreeEdge as WireEdge, TreeNode as WireNode } from "@pi-canopy/shared/tree/tree";
import type { ELK, ElkExtendedEdge, ElkNode, LayoutOptions } from "elkjs/lib/elk-api";
import { type TreeEdge, treeEdges } from "./tree";

/** Fixed card size (spec §6.7), so layout needs no measuring pass. */
export const CARD_WIDTH = 260;
export const CARD_HEIGHT = 96;
/** Horizontal gap between two roots laid out side by side. */
export const ROOT_GAP = 160;
/** Horizontal gap between a parent's column and its children's column. */
export const COLUMN_GAP = 48;
/** Vertical gap between two cards in one column. */
export const ROW_GAP = 20;

/**
 * ELK mrtree settings: a tree read left to right, each parent centred beside its children, children
 * in the order they were created (thread-structure FR-G3). mrtree ties its column gap to
 * `nodeNode`, so layout keeps its y and sets each column's x from tree depth with `COLUMN_GAP`.
 * For the same reason ELK must not pack separate trees beside each other: their columns would then
 * land on top of one another. The canvas draws the edges, so ELK routes none.
 */
export const LAYOUT_OPTIONS: LayoutOptions = {
  "elk.algorithm": "mrtree",
  "elk.direction": "RIGHT",
  "elk.spacing.nodeNode": String(ROW_GAP),
  "elk.mrtree.weighting": "MODEL_ORDER",
  "elk.separateConnectedComponents": "false",
};

export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface LayoutResult {
  /** Top-left corner of each card, in flow coordinates. */
  readonly positions: ReadonlyMap<string, Point>;
  /** The tree that was laid out: one edge into each card that has a parent on screen. */
  readonly tree: readonly TreeEdge[];
  /** Wall time of the whole layout, worker round trip included. */
  readonly ms: number;
}

/** Set once the first real layout of this page load has been measured. */
let firstLayoutMeasured = false;

/**
 * Record the first real layout of the page load as the `graph-layout-first` mark and measure, for
 * the devtools Performance panel. Best effort: a missing User Timing API is ignored.
 */
function measureFirstLayout(started: number): void {
  if (firstLayoutMeasured) return;
  firstLayoutMeasured = true;
  try {
    performance.mark("graph-layout-first", { startTime: started });
    performance.measure("graph-layout-first", { start: started, end: performance.now() });
  } catch {
    // No User Timing API (or an old one): the measure is a debugging aid only.
  }
}

/** What layout reads from the graph: ids and grouping only, never status. */
export type LayoutNode = Pick<WireNode, "id" | "rootId">;
export type LayoutEdge = Pick<WireEdge, "id" | "kind" | "source" | "target">;

/**
 * Lay out every root as its own ELK tree, then place the roots side by side in the order they
 * first appear in `nodes`, with their first cards (the heads) on one line. The tree is `treeEdges`: a node that waits on another hangs under
 * it, any other node under its fork parent (thread-structure FR-G1). Edges that cross roots
 * take no part. A node whose parent is not shown starts a tree of its own.
 */
export async function layoutGraph({
  elk,
  nodes,
  edges,
}: {
  elk: Pick<ELK, "layout">;
  nodes: Iterable<LayoutNode>;
  edges: Iterable<LayoutEdge>;
}): Promise<LayoutResult> {
  const started = performance.now();
  const roots = new Map<string, { children: ElkNode[]; edges: ElkExtendedEdge[] }>();
  const rootOf = new Map<string, string>();
  for (const node of nodes) {
    rootOf.set(node.id, node.rootId);
    let root = roots.get(node.rootId);
    if (root === undefined) {
      root = { children: [], edges: [] };
      roots.set(node.rootId, root);
    }
    root.children.push({ id: node.id, width: CARD_WIDTH, height: CARD_HEIGHT });
  }
  const tree = treeEdges({
    nodes: [...rootOf].map(([id, rootId]) => ({ id, rootId })),
    edges,
  });
  const parentOf = new Map<string, string>();
  for (const edge of tree) {
    parentOf.set(edge.target, edge.source);
    const rootId = rootOf.get(edge.target) ?? "";
    roots.get(rootId)?.edges.push({ id: edge.id, sources: [edge.source], targets: [edge.target] });
  }

  const laidOut = await Promise.all(
    [...roots].map(([id, root]) => {
      const graph: ElkNode = {
        id,
        layoutOptions: LAYOUT_OPTIONS,
        children: root.children,
        edges: root.edges,
      };
      return elk.layout(graph);
    }),
  );

  const depthOf = depths(parentOf);
  const positions = new Map<string, Point>();
  let offsetX = 0;
  let top = Infinity;
  for (const root of laidOut) {
    const children = root.children ?? [];
    const headY = children.find((child) => depthOf(child.id) === 0)?.y ?? 0;
    let right = 0;
    for (const child of children) {
      const x = depthOf(child.id) * (CARD_WIDTH + COLUMN_GAP);
      const y = (child.y ?? 0) - headY;
      right = Math.max(right, x + CARD_WIDTH);
      top = Math.min(top, y);
      positions.set(child.id, { x: offsetX + x, y });
    }
    offsetX += right + ROOT_GAP;
  }
  // The highest card sits at y 0.
  for (const [id, point] of positions) positions.set(id, { x: point.x, y: point.y - top });
  measureFirstLayout(started);
  return { positions, tree, ms: performance.now() - started };
}

/**
 * Each node's depth from the first card of its tree, memoised. A cycle in bad data must not hang the
 * page, so a node seen again while its depth is being worked out counts as a first card.
 */
function depths(parentOf: ReadonlyMap<string, string>): (id: string) => number {
  const memo = new Map<string, number>();
  const visiting = new Set<string>();
  const depthOf = (id: string): number => {
    const known = memo.get(id);
    if (known !== undefined) return known;
    const parent = parentOf.get(id);
    if (parent === undefined || visiting.has(parent)) return 0;
    visiting.add(id);
    const depth = depthOf(parent) + 1;
    visiting.delete(id);
    memo.set(id, depth);
    return depth;
  };
  return depthOf;
}
