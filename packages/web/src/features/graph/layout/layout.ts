import type { GraphEdge, GraphNode } from "@pi-canopy/shared/api/views";
import type { ELK, ElkExtendedEdge, ElkNode, LayoutOptions } from "elkjs/lib/elk-api";

/** Fixed card size (spec §6.7), so layout needs no measuring pass. */
export const CARD_WIDTH = 260;
export const CARD_HEIGHT = 96;
/** Horizontal gap between two roots laid out side by side. */
export const ROOT_GAP = 160;

/**
 * ELK layered settings from spec §6.7; spacing tuned to the 260×96 card. Edges are drawn along
 * the routes ELK returns (thread-structure FR-G3), so they bend around cards instead of cutting
 * through them. ORTHOGONAL routing gives right-angle bends that read as a tree.
 */
export const LAYOUT_OPTIONS: LayoutOptions = {
  "elk.algorithm": "layered",
  "elk.direction": "DOWN",
  "elk.layered.crossingMinimization.strategy": "LAYER_SWEEP",
  "elk.edgeRouting": "ORTHOGONAL",
  "elk.spacing.nodeNode": "40",
  "elk.layered.spacing.nodeNodeBetweenLayers": "72",
  "elk.spacing.edgeNode": "24",
  "elk.layered.spacing.edgeNodeBetweenLayers": "24",
};

export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface LayoutResult {
  /** Top-left corner of each card, in flow coordinates. */
  readonly positions: ReadonlyMap<string, Point>;
  /**
   * Each laid-out edge's route by edge id, from its start through its bends to its end, in flow
   * coordinates. Edges between roots take no part in layout and have no route.
   */
  readonly routes: ReadonlyMap<string, readonly Point[]>;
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
export type LayoutNode = Pick<GraphNode, "id" | "rootId">;
export type LayoutEdge = Pick<GraphEdge, "id" | "kind" | "source" | "target">;

/**
 * Lay out every root as its own ELK layered graph, then place the roots side by side in the order
 * they first appear in `nodes`. Only parent edges shape the tree (thread-structure FR-G1): each
 * child sits a row below its parent, and a dependency edge takes no part in layout. Edges that
 * cross roots take no part either.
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
  for (const edge of edges) {
    if (edge.kind !== "parent") continue;
    const rootId = rootOf.get(edge.source);
    if (rootId === undefined || rootId !== rootOf.get(edge.target)) continue;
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

  const positions = new Map<string, Point>();
  const routes = new Map<string, readonly Point[]>();
  let offsetX = 0;
  for (const root of laidOut) {
    for (const child of root.children ?? []) {
      positions.set(child.id, { x: offsetX + (child.x ?? 0), y: child.y ?? 0 });
    }
    for (const edge of root.edges ?? []) {
      const route = routeOf(edge, offsetX);
      if (route !== undefined) routes.set(edge.id, route);
    }
    offsetX += (root.width ?? 0) + ROOT_GAP;
  }
  measureFirstLayout(started);
  return { positions, routes, ms: performance.now() - started };
}

/**
 * An edge's route, shifted right by its root's offset. ELK gives an edge between two cards one
 * section; an edge with none (or a split one, which layered layout does not produce) gets no route.
 */
function routeOf(edge: ElkExtendedEdge, offsetX: number): Point[] | undefined {
  const [section, ...rest] = edge.sections ?? [];
  if (section === undefined || rest.length > 0) return undefined;
  const points = [section.startPoint, ...(section.bendPoints ?? []), section.endPoint];
  return points.map((point) => ({ x: offsetX + point.x, y: point.y }));
}
