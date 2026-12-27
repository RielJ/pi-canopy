import type { TreeEdge as WireEdge, TreeNode as WireNode } from "@pi-canopy/shared/tree/tree";
import type { ELK, ElkExtendedEdge, ElkNode, LayoutOptions } from "elkjs/lib/elk-api";
import { sideEdges, type TreeEdge, treeEdges } from "./tree";

/** Fixed card size (spec §6.7), so layout needs no measuring pass. */
export const CARD_WIDTH = 260;
export const CARD_HEIGHT = 96;
/** Horizontal gap between two roots laid out side by side. */
export const ROOT_GAP = 160;
/** Vertical gap between a parent's row and its children's row. */
export const ROW_GAP = 72;

/**
 * ELK mrtree settings: a tree, each parent centred over its children, children in the order they
 * were created (thread-structure FR-G3). mrtree ties its row gap to `nodeNode`, so layout keeps
 * its x and sets each row's y from tree depth with `ROW_GAP`. Edges are drawn by the canvas as
 * curves from the parent's bottom centre to the child's top centre, so ELK routes none.
 * Because layout sets the rows, ELK must not pack separate trees below one another: their rows
 * would then land on top of each other.
 */
export const LAYOUT_OPTIONS: LayoutOptions = {
  "elk.algorithm": "mrtree",
  "elk.direction": "DOWN",
  "elk.spacing.nodeNode": "40",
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
  /** The waits the tree does not show, drawn as thin lines; layout ignores them. */
  readonly side: readonly TreeEdge[];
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
 * first appear in `nodes`. A root that hangs under a node of another root is laid out with it. The tree is `treeEdges`: a node that waits on another hangs under
 * it, any other node under its fork parent (thread-structure FR-G1). Dependencies that
 * cross roots take no part. A node whose parent is not shown starts a tree of its own.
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
  const rootOf = new Map<string, string>();
  for (const node of nodes) rootOf.set(node.id, node.rootId);
  const shown = {
    nodes: [...rootOf].map(([id, rootId]) => ({ id, rootId })),
    edges: [...edges],
  };
  const tree = treeEdges(shown);
  const side = sideEdges({ ...shown, tree });
  const parentOf = new Map<string, string>();
  /** The root each root hangs under. */
  const rootAbove = new Map<string, string>();
  for (const edge of tree) {
    parentOf.set(edge.target, edge.source);
    const [above, own] = [rootOf.get(edge.source), rootOf.get(edge.target)];
    if (above !== undefined && own !== undefined && above !== own) rootAbove.set(own, above);
  }
  const topRoot = (rootId: string): string => {
    const seen = new Set<string>();
    let top = rootId;
    for (let above = rootAbove.get(top); above !== undefined && !seen.has(above);) {
      seen.add(top);
      top = above;
      above = rootAbove.get(top);
    }
    return top;
  };

  const roots = new Map<string, { children: ElkNode[]; edges: ElkExtendedEdge[] }>();
  for (const [id, rootId] of rootOf) {
    const top = topRoot(rootId);
    let root = roots.get(top);
    if (root === undefined) {
      root = { children: [], edges: [] };
      roots.set(top, root);
    }
    root.children.push({ id, width: CARD_WIDTH, height: CARD_HEIGHT });
  }
  for (const edge of tree) {
    const top = topRoot(rootOf.get(edge.target) ?? "");
    roots.get(top)?.edges.push({ id: edge.id, sources: [edge.source], targets: [edge.target] });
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
  for (const root of laidOut) {
    const children = root.children ?? [];
    const left = Math.min(...children.map((child) => child.x ?? 0));
    let right = 0;
    for (const child of children) {
      const x = (child.x ?? 0) - left;
      right = Math.max(right, x + CARD_WIDTH);
      const y = depthOf(child.id) * (CARD_HEIGHT + ROW_GAP);
      positions.set(child.id, { x: offsetX + x, y });
    }
    offsetX += right + ROOT_GAP;
  }
  measureFirstLayout(started);
  return { positions, tree, side, ms: performance.now() - started };
}

/**
 * Each node's depth below the top of its tree, memoised. A cycle in bad data must not hang the
 * page, so a node seen again while its depth is being worked out counts as a top.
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
