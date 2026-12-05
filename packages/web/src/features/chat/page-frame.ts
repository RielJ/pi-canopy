/**
 * The page frame: the widest the app gets (2560 px), centred. Wide enough that a desktop window
 * uses its full width; the chat column keeps its own reading width inside. The app top bar and the chat page's three
 * sections (outline | chat card | graph) share it, so the page title lines up with the left
 * column's left edge and the last tab with the right column's right edge, on every page.
 * Side padding: 16 px below `lg`, 24 px from `lg` (the bar adds the safe-area insets).
 */
export const PAGE_FRAME = "mx-auto w-full max-w-[160rem]";

/** Media queries for the chat page's columns (Tailwind `lg` and `xl`). */
export const LEFT_COLUMN_QUERY = "(min-width: 1024px)";
export const RIGHT_COLUMN_QUERY = "(min-width: 1280px)";
