import { rowsOf } from "@pi-canopy/shared/places/rows";
import type { TreeEdge as WireEdge, TreeNode as WireNode } from "@pi-canopy/shared/tree/tree";
import type { ELK, ElkExtendedEdge, ElkNode, LayoutOptions } from "elkjs/lib/elk-api";
import { NONE_STARTED, type StartedBy } from "@/features/threads/started-by";
import { type TreeLine, treeLines } from "./tree";

/** Fixed card size (spec §6.7), so layout needs no measuring pass. */
export const CARD_WIDTH = 260;
export const CARD_HEIGHT = 96;
/** Horizontal gap between two roots laid out side by side. */
export const ROOT_GAP = 160;
/** Vertical gap between two rows. */
export const ROW_GAP = 72;
/** Keeps room for a line that passes a row without a card in it. */
const LINE_WIDTH = 2;

/**
 * ELK mrtree settings: a tree, each parent centred over its children, children in the order they
 * were created (thread-structure FR-G3). mrtree ties its row gap to `nodeNode`, so layout keeps
 * its x and sets each row's y with `ROW_GAP`. Edges are drawn by the canvas as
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
  /** The tree that was laid out: one line into each card that has a card above it. */
  readonly tree: readonly TreeLine[];
  /** The rows with a card in them, from the top. `y` is the top of the cards. */
  readonly rows: readonly GraphRow[];
  /** Wall time of the whole layout, worker round trip included. */
  readonly ms: number;
}

export interface GraphRow {
  /** As agents see it in `list_nodes`. A row whose cards are all hidden is left out. */
  readonly row: number;
  readonly y: number;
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

/** What layout reads from the graph: ids and places only, never status. */
export type LayoutNode = Pick<WireNode, "id" | "rootId" | "parentId" | "afterId">;
export type LayoutEdge = Pick<WireEdge, "kind" | "source" | "target">;

/**
 * Lay out every root as its own ELK tree, then place the roots side by side in the order they
 * first appear in `nodes`. A root that hangs under a node of another root is laid out with it. The
 * lines are `treeLines`, the rows `rowsOf`: a wait lowers a card and never moves its line. Both
 * read all of `nodes`, hidden ones too, so hiding a card changes no other card's row number.
 */
export async function layoutGraph({
  elk,
  nodes,
  edges,
  isShown = () => true,
  started = NONE_STARTED,
}: {
  elk: Pick<ELK, "layout">;
  nodes: Iterable<LayoutNode>;
  /** Only what a node waits for counts. */
  edges: Iterable<LayoutEdge>;
  isShown?: (id: string) => boolean;
  /** Sessions drawn below the one that started them. */
  started?: StartedBy;
}): Promise<LayoutResult> {
  const startedAt = performance.now();
  const all = [...nodes];
  const rootOf = new Map(all.filter(({ id }) => isShown(id)).map((node) => [node.id, node.rootId]));
  const tree = treeLines({ nodes: all, isShown, started });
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

  // Hidden cards count too, so the drawn lines are not enough.
  const rowOf = drawnRows({ nodes: all, edges, tree: treeLines({ nodes: all, started }) });
  const usedRows = [...new Set([...rootOf.keys()].map(rowOf))].toSorted((a, b) => a - b);
  /** Where each row is on the canvas, counted from 0 without the empty ones. */
  const levelOfRow = new Map(usedRows.map((row, level) => [row, level]));
  const levelOf = (id: string) => levelOfRow.get(rowOf(id)) ?? 0;

  const roots = new Map<string, { children: ElkNode[]; edges: ElkExtendedEdge[] }>();
  for (const [id, rootId] of rootOf) {
    const top = topRoot(rootId);
    let root = roots.get(top);
    if (root === undefined) {
      root = { children: [], edges: [] };
      roots.set(top, root);
    }
    // ELK puts a node one level below its parent. A card further down gets a thin node in each level
    // between, which also keeps other cards off its line.
    const parent = parentOf.get(id);
    const link = (source: string, target: string) =>
      root.edges.push({ id: `${source}>${target}`, sources: [source], targets: [target] });
    let above = parent;
    for (let level = parent === undefined ? 0 : levelOf(parent) + 1; level < levelOf(id); level++) {
      const passing = `pass:${level}:${id}`;
      root.children.push({ id: passing, width: LINE_WIDTH, height: CARD_HEIGHT });
      if (above !== undefined) link(above, passing);
      above = passing;
    }
    root.children.push({ id, width: CARD_WIDTH, height: CARD_HEIGHT });
    if (above !== undefined) link(above, id);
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

  const topOf = (level: number) => level * (CARD_HEIGHT + ROW_GAP);
  const positions = new Map<string, Point>();
  let offsetX = 0;
  for (const root of laidOut) {
    const children = (root.children ?? []).filter(({ id }) => rootOf.has(id));
    const left = Math.min(...children.map((child) => child.x ?? 0));
    let right = 0;
    for (const child of children) {
      const x = (child.x ?? 0) - left;
      right = Math.max(right, x + CARD_WIDTH);
      positions.set(child.id, { x: offsetX + x, y: topOf(levelOf(child.id)) });
    }
    offsetX += right + ROOT_GAP;
  }
  measureFirstLayout(startedAt);
  const rows = usedRows.map((row, level) => ({ row, y: topOf(level) }));
  return { positions, tree, rows, ms: performance.now() - startedAt };
}

/**
 * The row each card is drawn in: its row in its own session, and for a started session the rows of
 * its starter on top of that.
 */
function drawnRows({
  nodes,
  edges,
  tree,
}: {
  nodes: readonly LayoutNode[];
  edges: Iterable<LayoutEdge>;
  tree: readonly TreeLine[];
}): (id: string) => number {
  const waits = new Map<string, string[]>();
  for (const { kind, source, target } of edges) {
    if (kind === "dependency") waits.set(target, [...(waits.get(target) ?? []), source]);
  }
  const rows = rowsOf(
    nodes.map(({ id, parentId, afterId = null }) => ({
      id,
      parentId,
      afterId,
      waitsFor: waits.get(id) ?? [],
    })),
  );
  const rootOf = new Map(nodes.map(({ id, rootId }) => [id, rootId]));
  const starterOf = new Map<string, string>();
  for (const { source, target } of tree) {
    const root = rootOf.get(target);
    if (root !== undefined && root !== rootOf.get(source)) starterOf.set(root, source);
  }
  const rowOf = (id: string, seen: ReadonlySet<string> = new Set()): number => {
    const own = rows.get(id) ?? 0;
    const root = rootOf.get(id) ?? id;
    const starter = starterOf.get(root);
    if (starter === undefined || seen.has(root)) return own;
    return own + rowOf(starter, new Set([...seen, root])) + 1;
  };
  return (id) => rowOf(id);
}
