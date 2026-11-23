import { createContext, use } from "react";
import { createStore, useStore, type StoreApi } from "zustand";
import type { GraphSync } from "@/features/sync";
import type { ThreadFilter } from "./filter";
import type { Direction } from "./graph-nav";

/** Canvas UI state that many cards read: kept out of React Flow's node data so cards re-render alone. */
export type GraphViewState = {
  /** The hovered or focused card's lineage; null when nothing is highlighted. */
  readonly lineage: ReadonlySet<string> | null;
  /** The card that holds the roving tab stop. */
  readonly activeId: string | null;
  /** Set by an arrow key: the active card takes focus once it is rendered, then clears this. */
  readonly focusPending: boolean;
  /** The URL's thread filter; cards that don't match it are dimmed. Empty means no filter. */
  readonly filter: ThreadFilter;
};

export function createGraphViewStore(): StoreApi<GraphViewState> {
  return createStore<GraphViewState>(() => ({
    lineage: null,
    activeId: null,
    focusPending: false,
    filter: {},
  }));
}

/** What `ThreadNode` and `ThreadEdge` need from the canvas. Every member is stable. */
export type GraphContextValue = {
  readonly graph: GraphSync;
  readonly view: StoreApi<GraphViewState>;
  highlight(threadId: string | null): void;
  open(threadId: string): void;
  actions(threadId: string): void;
  move(threadId: string, direction: Direction): void;
};

export const GraphContext = createContext<GraphContextValue | null>(null);

export function useGraphContext(): GraphContextValue {
  const value = use(GraphContext);
  if (value === null) throw new Error("useGraphContext needs a GraphContext provider");
  return value;
}

export type Emphasis = "normal" | "lit" | "dim";

/**
 * A card's emphasis. A highlighted lineage wins: its cards are lit and the rest dim. Otherwise a
 * card the filter doesn't match is dim. `matched` comes from the caller, which has the thread.
 */
export function useNodeEmphasis(
  view: StoreApi<GraphViewState>,
  id: string,
  matched: boolean,
): Emphasis {
  return useStore(view, (s) => emphasis(s.lineage, s.lineage?.has(id) ?? false, matched));
}

/** An edge is lit when both ends are in the lineage, and matched when both ends match the filter. */
export function useEdgeEmphasis(
  view: StoreApi<GraphViewState>,
  source: string,
  target: string,
  matched: boolean,
): Emphasis {
  return useStore(view, (s) =>
    emphasis(
      s.lineage,
      (s.lineage?.has(source) ?? false) && (s.lineage?.has(target) ?? false),
      matched,
    ),
  );
}

function emphasis(
  lineage: ReadonlySet<string> | null,
  inLineage: boolean,
  matched: boolean,
): Emphasis {
  if (lineage !== null) return inLineage ? "lit" : "dim";
  return matched ? "normal" : "dim";
}
