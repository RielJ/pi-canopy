/** Marks the chat's header (crumbs, meta, tags, status). It scrolls with the chat; not sticky. */
export const TOP_BAR_ATTRIBUTE = "data-top-bar";

/**
 * Where the window's visible area starts below the sticky app header (the page's first `header`).
 * The chat's own header scrolls away, so it never covers the transcript.
 */
export function topBarsBottom(): number {
  return document.querySelector("header")?.getBoundingClientRect().bottom ?? 0;
}
