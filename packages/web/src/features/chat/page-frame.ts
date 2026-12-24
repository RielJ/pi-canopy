/**
 * The page frame: the widest the app gets, centred. The app top bar and the chat page's three
 * sections (outline | chat card | graph) share it, so the page title lines up with the left
 * column's left edge and the last tab with the right column's right edge, on every page.
 * Side padding: 16 px below `lg`, 24 px from `lg` (the bar adds the safe-area insets).
 */
export const PAGE_FRAME = "mx-auto w-full max-w-[90rem]";

/**
 * From lg up the chat page does not scroll: its frame is the viewport under the app header
 * (`--app-header-h` plus its 1px border), and the chat column scrolls inside it.
 */
export const FRAME_HEIGHT =
  "lg:h-[calc(100dvh-var(--app-header-h)-1px-env(safe-area-inset-top)-env(safe-area-inset-bottom))] lg:flex-none";

/** Media queries for the chat page's columns (Tailwind `lg` and `xl`). */
export const LEFT_COLUMN_QUERY = "(min-width: 1024px)";
/** Below the left column: the session list and the page take turns on screen. */
export const ONE_COLUMN_QUERY = "(max-width: 1023px)";
export const RIGHT_COLUMN_QUERY = "(min-width: 1280px)";
