/** Marks the chat's header (back, title, meta, tags). It sticks to the top of the chat's scroll. */
export const TOP_BAR_ATTRIBUTE = "data-top-bar";

/** Where the window's visible area starts below the sticky app header (the page's first `header`). */
export function topBarsBottom(): number {
  return document.querySelector("header")?.getBoundingClientRect().bottom ?? 0;
}

/**
 * The sticky chat header's height: once stuck it covers that much of the top of the chat's view.
 * Its height, not its box: before it sticks it sits above the transcript and covers nothing, but a
 * jump lands where it will be stuck. `chat` is what to look in: with several chats on screen, the
 * one that scrolls.
 */
export function chatHeaderHeight(chat: ParentNode): number {
  const bar = chat.querySelector(`[${TOP_BAR_ATTRIBUTE}]`);
  return bar instanceof HTMLElement ? bar.offsetHeight : 0;
}
