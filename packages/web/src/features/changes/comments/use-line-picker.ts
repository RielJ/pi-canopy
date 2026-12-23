import type { ReviewSide } from "@pi-canopy/shared/review/review-comment";
import {
  useEffect,
  useRef,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type RefObject,
} from "react";

/** A finger held this long on a line number picks lines instead of scrolling. */
const LONG_PRESS_MS = 350;
const SCROLL_SLOP_PX = 8;
const EDGE_PX = 40;
const EDGE_STEP_PX = 16;

export type LineRange = {
  readonly side: ReviewSide;
  readonly from: number;
  readonly to: number;
  /** Shift was held: stretch the comment that is open to these lines. */
  readonly extends: boolean;
};

type Press = {
  readonly pointerId: number;
  readonly handle: HTMLElement;
  readonly side: ReviewSide;
  readonly from: number;
  readonly x: number;
  readonly y: number;
  to: number;
  isPicking: boolean;
  timer: number | undefined;
};

function handleOf(target: EventTarget): HTMLElement | null {
  return target instanceof Element ? target.closest<HTMLElement>("[data-line-handle]") : null;
}

const sideOfHandle = (handle: HTMLElement): ReviewSide =>
  handle.dataset["side"] === "old" ? "old" : "new";

/** The row's number on `side`; rows that do not exist there have none. */
function numberOfRow(row: Element | null | undefined, side: ReviewSide): number | undefined {
  const value = row?.getAttribute(`data-${side}`);
  return value === null || value === undefined ? undefined : Number(value);
}

/**
 * Picks lines of one hunk by its line numbers: press for one line, drag for more, hold and drag on
 * touch, Enter from the keyboard. The range stays on the side and in the hunk where it started.
 * The rows are marked with `data-picked="old|new"` on the DOM, so a drag renders nothing.
 */
export function useLinePicker({
  hunk,
  onPick,
}: {
  hunk: RefObject<HTMLElement | null>;
  onPick: (range: LineRange) => void;
}) {
  const press = useRef<Press>(undefined);

  function paint() {
    const current = press.current;
    for (const row of hunk.current?.querySelectorAll("[data-old], [data-new]") ?? []) {
      const number = current?.isPicking === true ? numberOfRow(row, current.side) : undefined;
      const isPicked =
        current !== undefined &&
        number !== undefined &&
        number >= Math.min(current.from, current.to) &&
        number <= Math.max(current.from, current.to);
      if (isPicked) row.setAttribute("data-picked", current.side);
      else row.removeAttribute("data-picked");
    }
  }

  function end() {
    window.clearTimeout(press.current?.timer);
    press.current = undefined;
    paint();
  }

  // Not React's: its touch listeners are passive, so they cannot stop the page from scrolling.
  useEffect(() => {
    const element = hunk.current;
    if (element === null) return;
    const holdPage = (event: TouchEvent) => {
      if (press.current?.isPicking === true) event.preventDefault();
    };
    element.addEventListener("touchmove", holdPage, { passive: false });
    return () => {
      element.removeEventListener("touchmove", holdPage);
      window.clearTimeout(press.current?.timer);
    };
  }, [hunk]);

  return {
    onPointerDown(event: PointerEvent) {
      const handle = handleOf(event.target);
      if (handle === null || event.button !== 0 || press.current !== undefined) return;
      const from = Number(handle.dataset["line"]);
      const isTouch = event.pointerType === "touch";
      // Keeps the text unselected and the open editor focused. A touch may still turn into a scroll.
      if (!isTouch) event.preventDefault();
      const started: Press = {
        pointerId: event.pointerId,
        handle,
        side: sideOfHandle(handle),
        from,
        to: from,
        x: event.clientX,
        y: event.clientY,
        isPicking: !isTouch,
        timer: undefined,
      };
      press.current = started;
      if (isTouch) {
        started.timer = window.setTimeout(() => {
          started.isPicking = true;
          paint();
        }, LONG_PRESS_MS);
      }
      handle.setPointerCapture(event.pointerId);
      paint();
    },
    onPointerMove(event: PointerEvent) {
      const current = press.current;
      if (current?.pointerId !== event.pointerId) return;
      if (!current.isPicking) {
        const moved = Math.hypot(event.clientX - current.x, event.clientY - current.y);
        if (moved > SCROLL_SLOP_PX) end();
        return;
      }
      const scroller = hunk.current?.closest("[data-diff-scroll]");
      if (scroller) {
        const { top, bottom } = scroller.getBoundingClientRect();
        if (event.clientY > bottom - EDGE_PX) scroller.scrollTop += EDGE_STEP_PX;
        else if (event.clientY < top + EDGE_PX) scroller.scrollTop -= EDGE_STEP_PX;
      }
      // By height only: wandering to the other side keeps the range on its own.
      const row = document
        .elementFromPoint(current.x, event.clientY)
        ?.closest("[data-old], [data-new]");
      const to = hunk.current?.contains(row ?? null) ? numberOfRow(row, current.side) : undefined;
      if (to === undefined || to === current.to) return;
      current.to = to;
      paint();
    },
    onPointerUp(event: PointerEvent) {
      const current = press.current;
      if (current?.pointerId !== event.pointerId) return;
      const { side, from, to } = current;
      end();
      onPick({ side, from, to, extends: event.shiftKey });
    },
    onPointerCancel: end,
    /** Only from the keyboard: a pointer has picked its lines when it came up. */
    onClick(event: MouseEvent) {
      const handle = handleOf(event.target);
      if (handle === null || event.detail !== 0) return;
      const line = Number(handle.dataset["line"]);
      onPick({ side: sideOfHandle(handle), from: line, to: line, extends: event.shiftKey });
    },
    /** Tab reaches a hunk's first line; the arrows go on from there, through the whole file. */
    onKeyDown(event: KeyboardEvent) {
      const handle = handleOf(event.target);
      if (handle === null || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
      event.preventDefault();
      const all = [
        ...(handle
          .closest("article")
          ?.querySelectorAll<HTMLElement>("[data-line-handle]:not([aria-hidden])") ?? []),
      ];
      all[all.indexOf(handle) + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
    },
  };
}
