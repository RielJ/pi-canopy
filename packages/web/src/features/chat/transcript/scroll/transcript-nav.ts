import { createContext, use } from "react";
import type { VirtuosoHandle } from "react-virtuoso";
import { createStore, type StoreApi } from "zustand";
import { BOLD_TITLE_ATTRIBUTE } from "../../content/bold-title";
import { NO_JUMP_TARGETS, type JumpTargets } from "../jump-targets";
import {
  chatRoot,
  coveredTop,
  maxScrollTop,
  scrollTopFor,
  scrollToTop,
  type Scroller,
} from "./scroller";

/** Where the reader is in the transcript; written by the list, read by the outline. */
export type NavState = {
  /** The topmost row in view. */
  readonly topRow: number;
  /**
   * How many of the top row's markdown headings have reached the top of the view: the outline
   * marks the last of them, or the row itself when none has.
   */
  readonly headingsAbove: number;
  readonly atBottom: boolean;
  /** Whether a move here went to a row: from then on a scroll up may leave the end. */
  readonly hasJumped: boolean;
  /** The last row whose end shows above the composer: rows after it end out of view. */
  readonly bottomRow: number;
  /** Where the header's status chip jumps to; written by the transcript. */
  readonly jumps: JumpTargets;
  /** The row of the call that started each background run, by run id; written by the transcript. */
  readonly runRows: ReadonlyMap<string, number>;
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
  /** What the list scrolls in: the chat card from lg up, the window (`null`, the default) below. */
  readonly attachScroller: (scroller: Scroller) => void;
  readonly scrollToRow: (row: number) => void;
  readonly scrollToHeading: (target: HeadingTarget) => void;
  readonly scrollToLatest: () => void;
};

/**
 * A message's markdown headings, in the order the outline numbers them. Scoped to the markdown,
 * so a fork card's own heading in the same row is never counted.
 */
export const MARKDOWN_HEADINGS = ["h1", "h2", "h3", "h4", "h5", "h6", `p[${BOLD_TITLE_ATTRIBUTE}]`]
  .map((tag) => `.chat-markdown ${tag}`)
  .join(", ");

/** A heading scrolled to sits this far below the top of the view. */
const HEADING_GAP = 8;
/** A heading this close below the view's top counts as reached, so a heading just jumped to is marked. */
export const HEADING_REACHED_PX = HEADING_GAP * 3;
/** Frames to wait for a row scrolled to by index to render its headings. */
const MAX_FRAMES = 30;

function rowElement(scroller: Scroller, key: string): Element | null {
  return chatRoot(scroller).querySelector(`[data-row-key="${CSS.escape(key)}"]`);
}

export function createTranscriptNav(): TranscriptNav {
  const store = createStore<NavState>(() => ({
    topRow: 0,
    headingsAbove: 0,
    atBottom: true,
    hasJumped: false,
    bottomRow: 0,
    jumps: NO_JUMP_TARGETS,
    runRows: new Map(),
  }));
  const handle: { current: VirtuosoHandle | null } = { current: null };
  let scroller: Scroller = null;

  // The row would land under the sticky bars: the app header (window only) and the chat header.
  const scrollToRow = (row: number) => {
    store.setState({ hasJumped: true });
    // `0 - x`, not `-x`: no `-0` when nothing covers the top.
    const offset = 0 - coveredTop(scroller);
    handle.current?.scrollToIndex({ index: row, align: "start", offset });
  };

  return {
    store,
    attach: (next) => {
      handle.current = next;
    },
    attachScroller: (next) => {
      scroller = next;
    },
    scrollToRow,
    // The scroller's end, not the last row's: the sticky composer sits after the list.
    scrollToLatest: () => {
      scrollToTop(scroller, maxScrollTop(scroller));
    },
    scrollToHeading: ({ row, key, index }) => {
      // The row may be outside the rendered range, so bring it in first, then find the heading
      // by position: the outline numbers headings in the order the markdown renders them.
      scrollToRow(row);
      let frames = 0;
      const find = () => {
        const heading = rowElement(scroller, key)?.querySelectorAll(MARKDOWN_HEADINGS)[index];
        if (heading !== undefined) {
          scrollToTop(scroller, scrollTopFor(scroller, heading, HEADING_GAP));
          return;
        }
        frames += 1;
        if (frames < MAX_FRAMES) requestAnimationFrame(find);
      };
      requestAnimationFrame(find);
    },
  };
}

/**
 * `handle`, scrolling by row index: the outline and plan anchors count the transcript's rows, and
 * the list holds items, where one activity group (FR-30a) holds several rows.
 */
export function withRowIndexes(
  handle: VirtuosoHandle,
  toItem: (row: number) => number,
): VirtuosoHandle {
  return {
    ...handle,
    scrollToIndex: (location) =>
      handle.scrollToIndex(
        typeof location === "number"
          ? toItem(location)
          : {
              ...location,
              index: typeof location.index === "number" ? toItem(location.index) : location.index,
            },
      ),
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
