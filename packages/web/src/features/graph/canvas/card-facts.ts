/**
 * Facts a card shows about its neighbours (thread-structure FR-G4, FR-G5, FR-13): which threads it
 * still waits on, how many of its waits settled, how many of its children need you, and which
 * threads it unblocks. Built
 * once per graph state for every card, so each card's selector is a map lookup, not a scan of
 * every edge.
 */
import type { GraphState } from "@/features/sync/graph-store";

export type CardFacts = {
  /** Ids of the dependencies that are not Done yet, in edge order. */
  readonly waitingOn: readonly string[];
  /** Dependencies that no longer block (Done or dropped): the n of the chip's "Waiting n/m". */
  readonly waitSettled: number;
  /** Dependencies in the graph: the m. One missing from the graph blocks nothing, so not counted. */
  readonly waitTotal: number;
  /** Children whose status is Needs you. */
  readonly needsYou: number;
  /**
   * FR-13: the ids behind the card's `unblocks N`, the same threads the server counts
   * (`unblocksOf` in server/src/features/sync/graph.ts), in the order they can start.
   */
  readonly unblocks: readonly string[];
};

const NONE: CardFacts = {
  waitingOn: [],
  waitSettled: 0,
  waitTotal: 0,
  needsYou: 0,
  unblocks: [],
};

type GraphNodes = GraphState["nodes"];

/**
 * The server's rule (`isRetired`, `isBlockingDependency`): a dropped thread waits on nothing and
 * is never counted or passed through; a Done one is passed through but not counted.
 */
const isDropped = (nodes: GraphNodes, id: string) => nodes.get(id)?.lifecycle === "dropped";
const stillWaits = (nodes: GraphNodes, id: string) => {
  const lifecycle = nodes.get(id)?.lifecycle;
  return lifecycle !== undefined && lifecycle !== "completed" && lifecycle !== "dropped";
};

function push(map: Map<string, string[]>, key: string, value: string): void {
  const list = map.get(key);
  if (list === undefined) map.set(key, [value]);
  else list.push(value);
}

/** The threads whose dependencies transitively include `id`, `id` excluded. */
function reachable(id: string, dependents: ReadonlyMap<string, readonly string[]>): Set<string> {
  const seen = new Set<string>([id]);
  const stack = [...(dependents.get(id) ?? [])];
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    if (seen.has(next)) continue;
    seen.add(next);
    stack.push(...(dependents.get(next) ?? []));
  }
  seen.delete(id);
  return seen;
}

/**
 * Every thread's `unblocks`: the waiting threads whose dependencies transitively include it,
 * ordered by their longest wait chain from it (what can start first comes first), then by title.
 */
function unblocksOf(state: GraphState): Map<string, string[]> {
  const { nodes } = state;
  const dependents = new Map<string, string[]>();
  const blockers = new Map<string, string[]>();
  for (const edge of state.edges.values()) {
    if (edge.kind !== "dependency" || !nodes.has(edge.target)) continue;
    if (isDropped(nodes, edge.target)) continue;
    push(dependents, edge.source, edge.target);
    push(blockers, edge.target, edge.source);
  }
  const title = (key: string) => nodes.get(key)?.title ?? key;
  const result = new Map<string, string[]>();
  for (const id of dependents.keys()) {
    if (isDropped(nodes, id)) continue;
    const after = reachable(id, dependents);
    // Longest chain from `id`, memoised; plans reject cycles, and a bad row reads as depth 0.
    const depth = new Map<string, number>([[id, 0]]);
    const depthOf = (key: string): number => {
      const known = depth.get(key);
      if (known !== undefined) return known;
      depth.set(key, 0);
      const inside = (blockers.get(key) ?? []).filter((b) => b === id || after.has(b));
      const value = 1 + Math.max(0, ...inside.map(depthOf));
      depth.set(key, value);
      return value;
    };
    const waiting = [...after]
      .filter((key) => stillWaits(nodes, key))
      .sort(
        (a, b) =>
          depthOf(a) - depthOf(b) || title(a).localeCompare(title(b), undefined, { numeric: true }),
      );
    if (waiting.length > 0) result.set(id, waiting);
  }
  return result;
}

const cache = new WeakMap<GraphState, ReadonlyMap<string, CardFacts>>();

function build(state: GraphState): ReadonlyMap<string, CardFacts> {
  const waits = new Map<string, { waitingOn: string[]; settled: number; total: number }>();
  for (const edge of state.edges.values()) {
    if (edge.kind !== "dependency") continue;
    const blocker = state.nodes.get(edge.source);
    if (blocker === undefined) continue;
    let wait = waits.get(edge.target);
    if (wait === undefined) {
      wait = { waitingOn: [], settled: 0, total: 0 };
      waits.set(edge.target, wait);
    }
    wait.total += 1;
    // The server's rule (`isBlockingDependency`): Done and dropped dependencies no longer block.
    if (blocker.status.kind === "done" || blocker.status.kind === "dropped") wait.settled += 1;
    else wait.waitingOn.push(edge.source);
  }
  const needsYou = new Map<string, number>();
  for (const node of state.nodes.values()) {
    if (node.parentId === null || node.status.kind !== "needs_you") continue;
    needsYou.set(node.parentId, (needsYou.get(node.parentId) ?? 0) + 1);
  }
  const unblocks = unblocksOf(state);
  const facts = new Map<string, CardFacts>();
  for (const id of new Set([...waits.keys(), ...needsYou.keys(), ...unblocks.keys()])) {
    const wait = waits.get(id);
    facts.set(id, {
      waitingOn: wait?.waitingOn ?? [],
      waitSettled: wait?.settled ?? 0,
      waitTotal: wait?.total ?? 0,
      needsYou: needsYou.get(id) ?? 0,
      unblocks: unblocks.get(id) ?? [],
    });
  }
  return facts;
}

/** The facts for one card; the same `NONE` object for a card with nothing to show. */
export function cardFacts(state: GraphState, id: string): CardFacts {
  let facts = cache.get(state);
  if (facts === undefined) {
    facts = build(state);
    cache.set(state, facts);
  }
  return facts.get(id) ?? NONE;
}

/**
 * The threads a card waits on: the server's `waitingOn`, which covers every waiting status. A
 * node without it (an older server, a fixture) falls back to its open dependencies on the graph.
 */
export function waitingOnIds(state: GraphState, id: string): readonly string[] {
  const node = state.nodes.get(id);
  if (node === undefined) return [];
  if (node.waitingOn !== undefined) return node.waitingOn;
  return node.status.kind === "waiting_on_sibling" ? cardFacts(state, id).waitingOn : [];
}
