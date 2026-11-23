import { createContext, use } from "react";
import type { VirtuosoHandle } from "react-virtuoso";
import { createStore, type StoreApi } from "zustand";

/** Where the reader is in the transcript; written by the list, read by the outline. */
export type NavState = {
  /** The topmost row in view. */
  readonly topRow: number;
  readonly atBottom: boolean;
};

/** A heading to show once its row is on screen: the `index`th heading in row `key`. */
export type HeadingTarget = { readonly row: number; readonly key: string; readonly index: number };

/**
 * The transcript's scroll position and the moves the outline makes (FR-31). One per thread view.
 * The transcript's list hands its handle to `attach`; the moves do nothing until it has.
 */
export type TranscriptNav = {
  readonly store: StoreApi<NavState>;
  /** A ref callback for the transcript's list. */
  readonly attach: (handle: VirtuosoHandle | null) => void;
  readonly scrollToRow: (row: number) => void;
  readonly scrollToHeading: (target: HeadingTarget) => void;
  readonly scrollToLatest: () => void;
};

const HEADINGS = "h1, h2, h3, h4, h5, h6";
/** Frames to wait for a row scrolled to by index to render its headings. */
const MAX_FRAMES = 30;

/** The height of the sticky app header, which covers the top of the window scroller. */
function headerOffset(): number {
  return document.querySelector("header")?.getBoundingClientRect().height ?? 0;
}

function rowElement(key: string): Element | null {
  return document.querySelector(`[data-row-key="${CSS.escape(key)}"]`);
}

export function createTranscriptNav(): TranscriptNav {
  const store = createStore<NavState>(() => ({ topRow: 0, atBottom: true }));
  const handle: { current: VirtuosoHandle | null } = { current: null };

  const scrollToRow = (row: number) => {
    handle.current?.scrollToIndex({ index: row, align: "start", offset: -headerOffset() });
  };

  return {
    store,
    attach: (next) => {
      handle.current = next;
    },
    scrollToRow,
    // The page bottom, not the last row's: the sticky composer sits after the list.
    scrollToLatest: () => {
      window.scrollTo({ top: document.documentElement.scrollHeight });
    },
    scrollToHeading: ({ row, key, index }) => {
      // The row may be outside the rendered range, so bring it in first, then find the heading
      // by position: the outline numbers headings in the order the markdown renders them.
      scrollToRow(row);
      let frames = 0;
      const find = () => {
        const heading = rowElement(key)?.querySelectorAll(HEADINGS)[index];
        if (heading !== undefined) {
          const top = heading.getBoundingClientRect().top + window.scrollY - headerOffset() - 8;
          window.scrollTo({ top });
          return;
        }
        frames += 1;
        if (frames < MAX_FRAMES) requestAnimationFrame(find);
      };
      requestAnimationFrame(find);
    },
  };
}

export const TranscriptNavContext = createContext<TranscriptNav | null>(null);

/** The thread view's nav, or `null` where the transcript renders without an outline. */
export function useTranscriptNav(): TranscriptNav | null {
  return use(TranscriptNavContext);
}

/** The thread view's nav, for the outline, which only renders inside a thread view. */
export function useRequiredNav(): TranscriptNav {
  const nav = use(TranscriptNavContext);
  if (nav === null) throw new Error("The outline needs a TranscriptNavContext provider.");
  return nav;
}
