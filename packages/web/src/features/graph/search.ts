import type { ThreadFilter } from "./filter/filter";

/** Canvas or the indented list (W8, §8). */
export type GraphViewMode = "graph" | "list";

/**
 * The graph routes' search params (`/` and `/r/:rootId`): the thread filter, the view, and the
 * thread to focus (W8 "Lineage & graph"). The router validates them; the graph only reads them.
 */
export type GraphSearch = ThreadFilter & {
  readonly view?: GraphViewMode;
  readonly focus?: string;
};

/** Drop empty values, so the URL carries only what is set. */
export function compactSearch(search: GraphSearch): GraphSearch {
  const q = search.q?.trim() === "" ? undefined : search.q;
  return {
    ...(q === undefined ? {} : { q }),
    ...(search.status === undefined || search.status.length === 0 ? {} : { status: search.status }),
    ...(search.mode === undefined || search.mode.length === 0 ? {} : { mode: search.mode }),
    ...(search.tag === undefined || search.tag.length === 0 ? {} : { tag: search.tag }),
    ...(search.hideSettled === true ? { hideSettled: true } : {}),
    ...(search.showMerged === true ? { showMerged: true } : {}),
    ...(search.view === undefined ? {} : { view: search.view }),
    ...(search.focus === undefined ? {} : { focus: search.focus }),
  };
}
