import { useCallback, useSyncExternalStore } from "react";

/** Phones: below Tailwind's `md` breakpoint (768px). */
export const PHONE_QUERY = "(max-width: 767px)";

/**
 * Whether a CSS media query matches, kept current as the window changes. Server and first render
 * agree on `false` only outside the browser; in the browser the first render already has the
 * answer, so the phone default (list view) never flashes the canvas first.
 */
export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      // jsdom has no `matchMedia`; there the query never matches.
      if (typeof window.matchMedia !== "function") return () => {};
      const list = window.matchMedia(query);
      list.addEventListener("change", onChange);
      return () => list.removeEventListener("change", onChange);
    },
    [query],
  );
  return useSyncExternalStore(
    subscribe,
    () => typeof window.matchMedia === "function" && window.matchMedia(query).matches,
    () => false,
  );
}
