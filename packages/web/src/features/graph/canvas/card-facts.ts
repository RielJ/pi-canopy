/**
 * Facts a card shows about its neighbours (thread-structure FR-G4, FR-G5): which threads it
 * still waits on, and how many of its children need you. Built once per graph state for every
 * card, so each card's selector is a map lookup, not a scan of every edge.
 */
import type { GraphState } from "@/features/sync/graph-store";

export type CardFacts = {
  /** Titles of the dependencies that are not Done yet, in edge order. */
  readonly waitingOn: readonly string[];
  /** Children whose status is Needs you. */
  readonly needsYou: number;
};

const NONE: CardFacts = { waitingOn: [], needsYou: 0 };

const cache = new WeakMap<GraphState, ReadonlyMap<string, CardFacts>>();

function build(state: GraphState): ReadonlyMap<string, CardFacts> {
  const waitingOn = new Map<string, string[]>();
  for (const edge of state.edges.values()) {
    if (edge.kind !== "dependency") continue;
    const blocker = state.nodes.get(edge.source);
    if (blocker === undefined || blocker.status.kind === "done") continue;
    const list = waitingOn.get(edge.target);
    if (list === undefined) waitingOn.set(edge.target, [blocker.title]);
    else list.push(blocker.title);
  }
  const needsYou = new Map<string, number>();
  for (const node of state.nodes.values()) {
    if (node.parentId === null || node.status.kind !== "needs_you") continue;
    needsYou.set(node.parentId, (needsYou.get(node.parentId) ?? 0) + 1);
  }
  const facts = new Map<string, CardFacts>();
  for (const id of new Set([...waitingOn.keys(), ...needsYou.keys()])) {
    facts.set(id, { waitingOn: waitingOn.get(id) ?? [], needsYou: needsYou.get(id) ?? 0 });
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
