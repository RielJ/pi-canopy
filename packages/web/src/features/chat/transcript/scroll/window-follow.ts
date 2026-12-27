import { isInOtherPane } from "@/features/panes/pane";
import { useEffect, useLayoutEffect, useMemo, useRef, type RefObject } from "react";
import { createRowGrowth } from "./row-growth";
import {
  maxScrollTop,
  readableBottom,
  scrollTopOf,
  scrollToTop,
  viewTop,
  type Scroller,
} from "./scroller";
import { HEADING_REACHED_PX, MARKDOWN_HEADINGS, type TranscriptNav } from "./transcript-nav";
import { setWindowRestored } from "./window-restored";

/** How far below the composer's top the list may end when a scroll down is back "at the bottom". */
const AT_BOTTOM_PX = 32;

/** Where the reader is, kept while the chat is hidden: then its scroller shows something else. */
type Place = {
  readonly scroller: Scroller;
  /** Held at the end. */
  stuck: boolean;
  top: number;
  isHidden: boolean;
};

/** What a reader scrolls with: wheel, finger, the scrollbar (or a button that jumps), keys. */
const READER_INPUT = ["wheel", "touchmove", "pointerdown", "keydown"] as const;

/**
 * The first row whose bottom shows below the view's top (or 0), how many of its markdown headings
 * have reached that top (the outline marks the section at the top, heading by heading), and the
 * last row whose end shows above the composer (an open question's card sits at its row's end).
 */
function placeIn(
  list: HTMLElement,
  scroller: Scroller,
): { topRow: number; headingsAbove: number; bottomRow: number } {
  const top = viewTop(scroller);
  const bottom = readableBottom(scroller);
  let place: { topRow: number; headingsAbove: number } | undefined;
  let bottomRow = 0;
  for (const row of list.querySelectorAll<HTMLElement>("[data-row-index]")) {
    const rect = row.getBoundingClientRect();
    if (rect.bottom <= bottom) bottomRow = Number(row.dataset.rowIndex);
    if (place !== undefined || rect.bottom <= top) continue;
    let headingsAbove = 0;
    for (const heading of row.querySelectorAll(MARKDOWN_HEADINGS)) {
      if (heading.getBoundingClientRect().top > top + HEADING_REACHED_PX) break;
      headingsAbove += 1;
    }
    place = { topRow: Number(row.dataset.rowIndex), headingsAbove };
  }
  return { ...(place ?? { topRow: 0, headingsAbove: 0 }), bottomRow };
}

/**
 * Keep the scroller (the chat card from lg up, else the window) at its end while the list's end is
 * in view, and report the reader's place to `nav`. Virtuoso's `followOutput` would align the last
 * row with the view's bottom, but the sticky composer sits after the list and covered the last
 * 75 px. Rendered rows (with Virtuoso's 600 px overscan) are not what is on screen, so the top row
 * is read from the DOM. `use-stick-to-bottom` only drives element scrollers, not the window, and
 * the same code must serve both, hence this hook.
 *
 * A chat that was hidden (`<Activity>`) shows again where its reader left it.
 *
 * Returns the list's `itemSize`, which keeps rows that grow on screen from moving the reader.
 */
export function useWindowFollow(
  list: RefObject<HTMLElement | null>,
  nav: TranscriptNav | null,
  scroller: Scroller = null,
): (row: HTMLElement) => number {
  const growth = useMemo(() => createRowGrowth(scroller), [scroller]);
  const kept = useRef<Place | null>(null);
  // A layout effect: the place is back before the chat is painted, and is kept before it is hidden.
  useLayoutEffect(() => {
    const left = kept.current;
    // Start stuck: Virtuoso opens at the last row, and the first resize takes the scroller's end.
    const place: Place =
      left?.scroller === scroller ? left : { scroller, stuck: true, top: 0, isHidden: false };
    kept.current = place;
    if (place.isHidden) {
      place.isHidden = false;
      scrollToTop(scroller, place.stuck ? maxScrollTop(scroller) : place.top);
      if (scroller === null) setWindowRestored(true);
    }
    return () => {
      place.isHidden = true;
      setWindowRestored(false);
    };
  }, [scroller]);
  useEffect(() => {
    const place = kept.current;
    if (place === null) return;
    // Virtuoso scrolls by itself while it opens, also up: that must not count as the reader leaving.
    let readerMoved = false;
    const onInput = (event: Event) => {
      if (!isInOtherPane(event.target, list.current)) readerMoved = true;
    };
    place.top = scrollTopOf(scroller);
    let frame = 0;
    const report = () => {
      frame = 0;
      const element = list.current;
      if (element !== null)
        nav?.store.setState({ atBottom: place.stuck, ...placeIn(element, scroller) });
    };
    const onScroll = () => {
      // The page that covers this chat moves the window before these listeners are gone.
      if (place.isHidden) return;
      // The list ends at the sticky composer's top, not the view's bottom: measured against the
      // view's bottom, a reader had to scroll up the composer's height in one go, and every row
      // that rendered on the way snapped them back. Only a scroll up lets go, and only the reader's
      // own or a jump to a row: Virtuoso's opening jumps go both ways and can leave the list's
      // end under the composer. Any such scroll up lets go, however small: a trackpad moves a few
      // px between two lines of a reply, so a distance to cover first would hold the reader here.
      const top = scrollTopOf(scroller);
      const end = list.current?.getBoundingClientRect().bottom;
      const isNearEnd = end !== undefined && end - readableBottom(scroller) <= AT_BOTTOM_PX;
      // Content that shrinks also moves the view up, but leaves it exactly at the end.
      if (Math.abs(maxScrollTop(scroller) - top) <= 1) place.stuck = true;
      else if (top < place.top) {
        if (readerMoved || nav?.store.getState().hasJumped === true) place.stuck = false;
        else if (isNearEnd) place.stuck = true;
      } else if (top > place.top && isNearEnd) place.stuck = true;
      place.top = top;
      if (frame === 0) frame = requestAnimationFrame(report);
    };
    // One scroll event can report a scroll of ours and the reader's together. Only the reader's part
    // may count, so `place.top` takes ours at once.
    const onMoved = () => {
      if (!place.isHidden) place.top = scrollTopOf(scroller);
    };
    const onResize = () => {
      if (!place.stuck || place.isHidden) return;
      // On a busy page the content can grow after the reader scrolled up but before that scroll's
      // event: scrolling to the end now would undo it, and the event would then find us at the end.
      const top = scrollTopOf(scroller);
      if (readerMoved && top < place.top && maxScrollTop(scroller) - top > 1) {
        place.stuck = false;
        return;
      }
      scrollToTop(scroller, maxScrollTop(scroller));
      onMoved();
    };
    const detachGrowth = growth.attach(onMoved);
    const target = scroller ?? window;
    target.addEventListener("scroll", onScroll, { passive: true });
    const listening = { passive: true, capture: true };
    for (const type of READER_INPUT) window.addEventListener(type, onInput, listening);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(onResize);
    if (scroller === null) {
      observer?.observe(document.documentElement);
    } else {
      // The card's own box only changes with the window; its content grows inside it.
      observer?.observe(scroller);
      for (const child of scroller.children) observer?.observe(child);
    }
    return () => {
      detachGrowth();
      target.removeEventListener("scroll", onScroll);
      for (const type of READER_INPUT) window.removeEventListener(type, onInput, listening);
      observer?.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [list, nav, scroller, growth]);
  return growth.itemSize;
}
