import { createContext, use } from "react";
import { createStore, useStore, type StoreApi } from "zustand";
import type { GraphSync } from "@/features/sync/graph-store";
import type { ThreadFilter } from "../filter/filter";
import type { Direction } from "./graph-nav";

/** Canvas UI state that many cards read: kept out of React Flow's node data so cards re-render alone. */
export type GraphViewState = {
  /** The hovered or focused card itself; null when none. */
  readonly hoveredId: string | null;
  /** The hovered or focused card's lineage, lit without dimming the rest; null when none. */
  readonly lineage: ReadonlySet<string> | null;
  /**
   * The threads the hovered or focused card unblocks, each with its 1-based start order, so each
   * of those cards can show which of `unblocks N` it is. Null when no card is hovered.
   */
  /** The threads the hovered or focused card waits on (`TreeNode.waitingOn`). Null: none. */
  readonly blocking: ReadonlySet<string> | null;
  /** The card that holds the roving tab stop. */
  readonly activeId: string | null;
  /** Set by an arrow key: the active card takes focus once it is rendered, then clears this. */
  readonly focusPending: boolean;
  /** The URL's thread filter; cards that don't match it are dimmed. Empty means no filter. */
  readonly filter: ThreadFilter;
  /** The lineage of the URL's `focus` thread; cards outside it are dimmed. Null: no focus. */
  readonly focus: ReadonlySet<string> | null;
  /** The URL's `focus` thread itself, ringed on the canvas. Null: no focus. */
  readonly focusId: string | null;
};

export function createGraphViewStore(): StoreApi<GraphViewState> {
  return createStore<GraphViewState>(() => ({
    hoveredId: null,
    lineage: null,
    blocking: null,
    activeId: null,
    focusPending: false,
    filter: {},
    focus: null,
    focusId: null,
  }));
}

/** What `ThreadNode` and `ThreadEdge` need from the canvas. Every member is stable. */
export type GraphContextValue = {
  readonly graph: GraphSync;
  readonly view: StoreApi<GraphViewState>;
  highlight(threadId: string | null): void;
  open(threadId: string): void;
  /** The thread chat's path, for Copy link; undefined once the thread is gone. */
  href(threadId: string): string | undefined;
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
 * A card's emphasis. A card in the hovered lineage is lit; a hover never dims anything
 * (thread-structure FR-G7). Otherwise a card outside the focused lineage, or one the filter
 * doesn't match, is dim. `matched` comes from the caller, which has the thread.
 */
export function useNodeEmphasis(
  view: StoreApi<GraphViewState>,
  id: string,
  matched: boolean,
): Emphasis {
  return useStore(view, (s) => emphasis(s, (set) => set.has(id), matched));
}

/** An edge is in a lineage when both ends are, and matched when both ends match the filter. */
export function useEdgeEmphasis(
  view: StoreApi<GraphViewState>,
  source: string,
  target: string,
  matched: boolean,
): Emphasis {
  return useStore(view, (s) => emphasis(s, (set) => set.has(source) && set.has(target), matched));
}

function emphasis(
  { lineage, focus }: Pick<GraphViewState, "lineage" | "focus">,
  within: (set: ReadonlySet<string>) => boolean,
  matched: boolean,
): Emphasis {
  if (lineage !== null && within(lineage)) return "lit";
  if (focus !== null && !within(focus)) return "dim";
  return matched ? "normal" : "dim";
}
