import { useEffect, type RefObject } from "react";
import { maxScrollTop, scrollToTop, viewBottom, viewTop, type Scroller } from "./scroller";
import { HEADING_REACHED_PX, MARKDOWN_HEADINGS, type TranscriptNav } from "./transcript-nav";

/** How far past the view's bottom the list may end and still count as "at the bottom". */
const AT_BOTTOM_PX = 32;

/**
 * The first row whose bottom shows below the view's top (or 0), and how many of its markdown
 * headings have reached that top: the outline marks the section at the top, heading by heading.
 */
function placeIn(list: HTMLElement, scroller: Scroller): { topRow: number; headingsAbove: number } {
  const top = viewTop(scroller);
  for (const row of list.querySelectorAll<HTMLElement>("[data-row-index]")) {
    if (row.getBoundingClientRect().bottom <= top) continue;
    let headingsAbove = 0;
    for (const heading of row.querySelectorAll(MARKDOWN_HEADINGS)) {
      if (heading.getBoundingClientRect().top > top + HEADING_REACHED_PX) break;
      headingsAbove += 1;
    }
    return { topRow: Number(row.dataset.rowIndex), headingsAbove };
  }
  return { topRow: 0, headingsAbove: 0 };
}

/**
 * Keep the scroller (the chat card from lg up, else the window) at its end while the list's end is
 * in view, and report the reader's place to `nav`. Virtuoso's `followOutput` would align the last
 * row with the view's bottom, but the sticky composer sits after the list and covered the last
 * 75 px. Rendered rows (with Virtuoso's 600 px overscan) are not what is on screen, so the top row
 * is read from the DOM. `use-stick-to-bottom` only drives element scrollers, not the window, and
 * the same code must serve both, hence this hook.
 */
export function useWindowFollow(
  list: RefObject<HTMLElement | null>,
  nav: TranscriptNav | null,
  scroller: Scroller = null,
) {
  useEffect(() => {
    // Start stuck: Virtuoso opens at the last row, and the first resize takes the scroller's end.
    let stuck = true;
    let frame = 0;
    const report = () => {
      frame = 0;
      const element = list.current;
      if (element !== null) nav?.store.setState({ atBottom: stuck, ...placeIn(element, scroller) });
    };
    const onScroll = () => {
      const end = list.current?.getBoundingClientRect().bottom;
      if (end !== undefined) stuck = end - viewBottom(scroller) <= AT_BOTTOM_PX;
      if (frame === 0) frame = requestAnimationFrame(report);
    };
    const onResize = () => {
      if (stuck) scrollToTop(scroller, maxScrollTop(scroller));
    };
    const target = scroller ?? window;
    target.addEventListener("scroll", onScroll, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(onResize);
    if (scroller === null) {
      observer?.observe(document.documentElement);
    } else {
      // The card's own box only changes with the window; its content grows inside it.
      observer?.observe(scroller);
      for (const child of scroller.children) observer?.observe(child);
    }
    return () => {
      target.removeEventListener("scroll", onScroll);
      observer?.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [list, nav, scroller]);
}
