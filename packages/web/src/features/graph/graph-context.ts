import { createContext, use } from "react";
import { createStore, useStore, type StoreApi } from "zustand";
import type { GraphSync } from "@/features/sync";
import type { Direction } from "./graph-nav";

/** Canvas UI state that many cards read: kept out of React Flow's node data so cards re-render alone. */
export type GraphViewState = {
  /** The hovered or focused card's lineage; null when nothing is highlighted. */
  readonly lineage: ReadonlySet<string> | null;
  /** The card that holds the roving tab stop. */
  readonly activeId: string | null;
  /** Set by an arrow key: the active card takes focus once it is rendered, then clears this. */
  readonly focusPending: boolean;
};

export function createGraphViewStore(): StoreApi<GraphViewState> {
  return createStore<GraphViewState>(() => ({
    lineage: null,
    activeId: null,
    focusPending: false,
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

/** A card's emphasis: re-renders only when this card's answer changes. */
export function useNodeEmphasis(view: StoreApi<GraphViewState>, id: string): Emphasis {
  return useStore(view, (s) => emphasis(s.lineage, s.lineage?.has(id) ?? false));
}

/** An edge is lit when both ends are in the lineage. */
export function useEdgeEmphasis(
  view: StoreApi<GraphViewState>,
  source: string,
  target: string,
): Emphasis {
  return useStore(view, (s) =>
    emphasis(s.lineage, (s.lineage?.has(source) ?? false) && (s.lineage?.has(target) ?? false)),
  );
}

function emphasis(lineage: ReadonlySet<string> | null, inLineage: boolean): Emphasis {
  if (lineage === null) return "normal";
  return inLineage ? "lit" : "dim";
}
