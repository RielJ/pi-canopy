/**
 * Facts a card shows about its neighbours (thread-structure FR-G4, FR-G5): which threads it
 * still waits on, how many of its waits settled, and how many of its children need you. Built
 * once per graph state for every card, so each card's selector is a map lookup, not a scan of
 * every edge.
 */
import type { GraphState } from "@/features/sync/graph-store";

export type CardFacts = {
  /** Titles of the dependencies that are not Done yet, in edge order. */
  readonly waitingOn: readonly string[];
  /** Dependencies that no longer block (Done or dropped): the n of the chip's "Waiting n/m". */
  readonly waitSettled: number;
  /** Dependencies in the graph: the m. One missing from the graph blocks nothing, so not counted. */
  readonly waitTotal: number;
  /** Children whose status is Needs you. */
  readonly needsYou: number;
};

const NONE: CardFacts = { waitingOn: [], waitSettled: 0, waitTotal: 0, needsYou: 0 };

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
    else wait.waitingOn.push(blocker.title);
  }
  const needsYou = new Map<string, number>();
  for (const node of state.nodes.values()) {
    if (node.parentId === null || node.status.kind !== "needs_you") continue;
    needsYou.set(node.parentId, (needsYou.get(node.parentId) ?? 0) + 1);
  }
  const facts = new Map<string, CardFacts>();
  for (const id of new Set([...waits.keys(), ...needsYou.keys()])) {
    const wait = waits.get(id);
    facts.set(id, {
      waitingOn: wait?.waitingOn ?? [],
      waitSettled: wait?.settled ?? 0,
      waitTotal: wait?.total ?? 0,
      needsYou: needsYou.get(id) ?? 0,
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
