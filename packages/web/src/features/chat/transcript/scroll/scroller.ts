import { createContext, use } from "react";
import { topBarsBottom } from "../../header/top-bars";

/**
 * What the transcript scrolls in: the chat card from `lg` up, where the page itself does not
 * scroll, or `null` for the window below `lg` (phones keep the document scroll, so iOS still
 * collapses its address bar and a tap on the status bar goes to the top).
 */
export type Scroller = HTMLElement | null;

/**
 * The chat page's scroller. `undefined` while the card that scrolls has not mounted yet: nothing
 * that scrolls should render then. Without a provider the window scrolls.
 */
export const ScrollerContext = createContext<Scroller | undefined>(null);

export function useScroller(): Scroller | undefined {
  return use(ScrollerContext);
}

/** Where the scroller's visible area starts, in viewport pixels: under the sticky app header. */
export function viewTop(scroller: Scroller): number {
  return scroller === null ? topBarsBottom() : scroller.getBoundingClientRect().top;
}

/** Where the scroller's visible area ends, in viewport pixels. */
export function viewBottom(scroller: Scroller): number {
  return scroller === null ? window.innerHeight : scroller.getBoundingClientRect().bottom;
}

/** How far the scroller is scrolled. */
export function scrollTopOf(scroller: Scroller): number {
  return scroller === null ? window.scrollY : scroller.scrollTop;
}

/** The furthest the scroller can scroll: its end, where the pinned composer sits. */
export function maxScrollTop(scroller: Scroller): number {
  if (scroller === null) {
    return Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
  }
  return Math.max(0, scroller.scrollHeight - scroller.clientHeight);
}

/** Scroll to `top`, in the scroller's own coordinates. */
export function scrollToTop(scroller: Scroller, top: number): void {
  if (scroller === null) window.scrollTo({ top });
  else scroller.scrollTop = top;
}

/** The scroll position that puts `element`'s top `gap` px below the top of the visible area. */
export function scrollTopFor(scroller: Scroller, element: Element, gap: number): number {
  return element.getBoundingClientRect().top - viewTop(scroller) + scrollTopOf(scroller) - gap;
}
