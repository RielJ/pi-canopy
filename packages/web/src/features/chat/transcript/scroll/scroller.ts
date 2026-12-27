import { createContext, use } from "react";
import { CHAT_PANE_ATTRIBUTE } from "@/features/panes/pane";
import { chatHeaderHeight, topBarsBottom } from "../../header/top-bars";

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

/**
 * Where to look up the chat's own parts: other chats can be on screen beside a card, or hidden
 * after the one the window scrolls.
 */
export function chatRoot(scroller: Scroller): ParentNode {
  return scroller ?? document.querySelector(`[${CHAT_PANE_ATTRIBUTE}]`) ?? document;
}

/** Where the scroller's top edge is, in viewport pixels: the window's is under the app header. */
function edgeTop(scroller: Scroller): number {
  return scroller === null ? topBarsBottom() : scroller.getBoundingClientRect().top;
}

/**
 * Where the scroller's visible area starts, in viewport pixels: under the sticky app header (the
 * window) and the chat's sticky header (both scrollers).
 */
export function viewTop(scroller: Scroller): number {
  return edgeTop(scroller) + chatHeaderHeight(chatRoot(scroller));
}

/** How much of the scroller's own top the sticky bars cover: where a jump puts a row. */
export function coveredTop(scroller: Scroller): number {
  return viewTop(scroller) - (scroller === null ? 0 : edgeTop(scroller));
}

/** Where the scroller's visible area ends, in viewport pixels. */
export function viewBottom(scroller: Scroller): number {
  return scroller === null ? window.innerHeight : scroller.getBoundingClientRect().bottom;
}

/**
 * Where the reader's view ends: above the sticky composer, or the card open in its place
 * (`data-composer-slot`), which covers the scroller's bottom.
 */
export function readableBottom(scroller: Scroller): number {
  const bottom = viewBottom(scroller);
  const composer = chatRoot(scroller).querySelector(
    'form[aria-label="Message"], [data-composer-slot]',
  );
  return composer === null ? bottom : Math.min(bottom, composer.getBoundingClientRect().top);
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
