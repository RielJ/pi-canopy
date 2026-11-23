/** Marks the chat's own sticky bar (title and Thread actions) under the app header. */
export const TOP_BAR_ATTRIBUTE = "data-top-bar";

/**
 * Where the window's visible area starts below the sticky bars: the app header (the page's first
 * `header`) and the chat's top bar. Both stick to the top, so the lower bottom edge wins.
 */
export function topBarsBottom(): number {
  let bottom = 0;
  for (const bar of [
    document.querySelector("header"),
    document.querySelector(`[${TOP_BAR_ATTRIBUTE}]`),
  ]) {
    if (bar !== null) bottom = Math.max(bottom, bar.getBoundingClientRect().bottom);
  }
  return bottom;
}
