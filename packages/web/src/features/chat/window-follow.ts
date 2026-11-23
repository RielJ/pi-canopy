import { useEffect, type RefObject } from "react";
import type { TranscriptNav } from "./transcript-nav";

/** How far past the window bottom the list may end and still count as "at the bottom". */
const AT_BOTTOM_PX = 32;

/** The height of the sticky app header, which covers the top of the window. */
function headerHeight(): number {
  return document.querySelector("header")?.getBoundingClientRect().height ?? 0;
}

/** The index of the first row whose bottom shows below the header, or 0. */
function topRowIn(list: HTMLElement): number {
  const top = headerHeight();
  for (const row of list.querySelectorAll<HTMLElement>("[data-row-index]")) {
    if (row.getBoundingClientRect().bottom > top) return Number(row.dataset.rowIndex);
  }
  return 0;
}

/**
 * Keep the window at the page bottom while the list's end is in view, and report the reader's
 * place to `nav`. Virtuoso's `followOutput` would align the last row with the window bottom, but
 * the sticky composer sits after the list in the page and covered the last 75 px. Rendered rows
 * (with Virtuoso's 600 px overscan) are not what is on screen, so the top row is read from the DOM.
 * `use-stick-to-bottom` only drives element scrollers, not the window, hence this hook.
 */
export function useWindowFollow(list: RefObject<HTMLElement | null>, nav: TranscriptNav | null) {
  useEffect(() => {
    // Start stuck: Virtuoso opens at the last row, and the first resize takes the page bottom.
    let stuck = true;
    let frame = 0;
    const report = () => {
      frame = 0;
      const element = list.current;
      if (element !== null) nav?.store.setState({ atBottom: stuck, topRow: topRowIn(element) });
    };
    const onScroll = () => {
      const end = list.current?.getBoundingClientRect().bottom;
      if (end !== undefined) stuck = end - window.innerHeight <= AT_BOTTOM_PX;
      if (frame === 0) frame = requestAnimationFrame(report);
    };
    const onResize = () => {
      if (stuck) window.scrollTo({ top: document.documentElement.scrollHeight });
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(onResize);
    observer?.observe(document.documentElement);
    return () => {
      window.removeEventListener("scroll", onScroll);
      observer?.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [list, nav]);
}
