/**
 * Facts a card shows about its neighbours (thread-structure FR-G4, FR-G5, FR-13): which threads it
 * still waits on, how many of its waits settled, how many of its children need you, and which
 * threads it unblocks. Built
 * once per graph state for every card, so each card's selector is a map lookup, not a scan of
 * every edge.
 */
import type { GraphState } from "@/features/sync/graph-store";
import { nodeTag, tagAndTitle } from "@/features/threads/node-tag";
import { waitText } from "@/features/threads/wait-text";

export type CardFacts = {
  /** Ids of the dependencies that are not Done yet, in edge order. */
  readonly waitingOn: readonly string[];
  /** Dependencies that no longer block (Done, dropped or handed over): the n of "Waiting n/m". */
  readonly waitSettled: number;
  /** Dependencies in the graph: the m. One missing from the graph blocks nothing, so not counted. */
  readonly waitTotal: number;
  /** Children whose status is Needs you. */
  readonly needsYou: number;
  /**
   * FR-13: the ids behind the card's `unblocks`, the same threads the server counts
   * (`unblocksOf` in server/src/features/sync/graph.ts), by tree number.
   */
  readonly unblocks: readonly string[];
  /** What it needs from a dependency, by that one's id, where a reason was given. */
  readonly needs: ReadonlyMap<string, string>;
};

const NONE: CardFacts = {
  waitingOn: [],
  waitSettled: 0,
  waitTotal: 0,
  needsYou: 0,
  unblocks: [],
  needs: new Map(),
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

/**
 * Every thread's `unblocks`: the waiting threads that depend on it directly, ordered by tree number,
 * then title. A thread further down a chain is listed by the thread it waits on.
 */
function unblocksOf(state: GraphState): Map<string, string[]> {
  const { nodes } = state;
  const result = new Map<string, string[]>();
  for (const edge of state.edges.values()) {
    if (edge.kind !== "dependency" || isDropped(nodes, edge.source)) continue;
    if (!stillWaits(nodes, edge.target)) continue;
    if (edge.handOver !== undefined && edge.handOver !== "open") continue;
    if (result.get(edge.source)?.includes(edge.target) === true) continue;
    push(result, edge.source, edge.target);
  }
  const number = (id: string) => nodes.get(id)?.number ?? Number.MAX_SAFE_INTEGER;
  const title = (id: string) => nodes.get(id)?.title ?? id;
  for (const list of result.values()) {
    list.sort(
      (a, b) =>
        number(a) - number(b) || title(a).localeCompare(title(b), undefined, { numeric: true }),
    );
  }
  return result;
}

const cache = new WeakMap<GraphState, ReadonlyMap<string, CardFacts>>();

function build(state: GraphState): ReadonlyMap<string, CardFacts> {
  const waits = new Map<
    string,
    { waitingOn: string[]; settled: number; total: number; needs: Map<string, string> }
  >();
  for (const edge of state.edges.values()) {
    if (edge.kind !== "dependency") continue;
    const blocker = state.nodes.get(edge.source);
    if (blocker === undefined) continue;
    let wait = waits.get(edge.target);
    if (wait === undefined) {
      wait = { waitingOn: [], settled: 0, total: 0, needs: new Map() };
      waits.set(edge.target, wait);
    }
    wait.total += 1;
    const need = waitText(edge);
    if (need !== undefined) wait.needs.set(edge.source, need);
    // Done and dropped dependencies no longer block, nor does one that handed its thing over. What
    // never comes is in `pausedBy`.
    const isSettled =
      edge.handOver === undefined
        ? blocker.status.kind === "done" || blocker.status.kind === "dropped"
        : edge.handOver !== "open";
    if (isSettled) wait.settled += 1;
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
      needs: wait?.needs ?? NONE.needs,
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

/** `3A Colours (the shared colour file)`, one line for each of `ids` that is in the graph. */
export function needLines(state: GraphState, id: string, ids: readonly string[]): string {
  const { needs } = cardFacts(state, id);
  return ids
    .flatMap((other) => {
      const node = state.nodes.get(other);
      if (node === undefined) return [];
      const need = needs.get(other);
      return [need === undefined ? tagAndTitle(node) : `${tagAndTitle(node)} (${need})`];
    })
    .join("\n");
}

/** `3B, 3B.5A`: the IDs the user sees for `ids`. */
export function tagsOf(state: Pick<GraphState, "nodes">, ids: readonly string[]): string {
  return ids
    .map((id) => {
      const node = state.nodes.get(id);
      return (node === undefined ? undefined : nodeTag(node)) ?? id;
    })
    .join(", ");
}

/** Every thread a card depends on, settled or not, and those it builds on: hovering it rings them. */
export function dependedOnIds(state: GraphState, id: string): ReadonlySet<string> {
  const ids = new Set(waitingOnIds(state, id));
  for (const edge of state.edges.values()) {
    if (edge.kind !== "parent" && edge.target === id) ids.add(edge.source);
  }
  return ids;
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
