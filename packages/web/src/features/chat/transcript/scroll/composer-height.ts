import { useCallback, type RefCallback } from "react";
import { useScroller } from "./scroller";

/** Set on the chat column: how much of its bottom the composer covers (`chat-scrollbar`). */
const COMPOSER_HEIGHT = "--composer-h";

/**
 * A ref for the sticky composer, or the card in its place: tells the chat column how tall it is, so
 * the column's scrollbar ends above it. The window's scrollbar (below `lg`) stays as it is.
 */
export function useComposerHeight(): RefCallback<HTMLElement> {
  const scroller = useScroller() ?? null;
  return useCallback(
    (composer: HTMLElement | null) => {
      if (composer === null || scroller === null) return undefined;
      const observer = new ResizeObserver(() => {
        scroller.style.setProperty(COMPOSER_HEIGHT, `${composer.offsetHeight}px`);
      });
      observer.observe(composer);
      return () => {
        observer.disconnect();
        scroller.style.removeProperty(COMPOSER_HEIGHT);
      };
    },
    [scroller],
  );
}
