import { viewTop, type Scroller } from "./scroller";

/**
 * Keeps a row that grows on screen from moving the reader. While the last scroll went up, Virtuoso
 * scrolls down by whatever its rows grew, to hold the view still when a row above it gets its real
 * height. It does the same when a row grows below the view's top, such as a reply being streamed,
 * and then the text jumps back a line at a time under the reader. Virtuoso has no option for this,
 * so its `scrollBy` is reduced by that growth: it measures (`itemSize`) and scrolls in one call.
 */
export function createRowGrowth(scroller: Scroller): {
  /** Virtuoso's `itemSize`: the size it would take itself, with the growth noted. */
  readonly itemSize: (row: HTMLElement) => number;
  /** Takes over the scroller's `scrollBy`; `onMoved` runs after each scroll. Returns the undo. */
  readonly attach: (onMoved: () => void) => () => void;
} {
  const sizes = new WeakMap<HTMLElement, number>();
  let grownInView = 0;
  return {
    itemSize(row) {
      const rect = row.getBoundingClientRect();
      const size = Math.round(rect.height / (row.parentElement?.currentCSSZoom ?? 1));
      const before = sizes.get(row);
      sizes.set(row, size);
      // A first measurement replaces the list's guess, which may have been for a row above.
      if (before !== undefined && before !== size && rect.bottom > viewTop(scroller)) {
        // The list may not scroll for this measurement; then the growth counts for nothing.
        if (grownInView === 0) queueMicrotask(() => (grownInView = 0));
        grownInView += size - before;
      }
      return size;
    },
    attach(onMoved) {
      const target: Pick<Window, "scrollBy"> = scroller ?? window;
      const own = Object.getOwnPropertyDescriptor(target, "scrollBy");
      const real = target.scrollBy.bind(target) as (options?: ScrollToOptions) => void;
      const scrollBy = (options?: ScrollToOptions | number, y?: number) => {
        const asked = typeof options === "number" ? { left: options, top: y ?? 0 } : options;
        const top = (asked?.top ?? 0) - grownInView;
        const isOnlyGrowth = grownInView !== 0 && top === 0;
        grownInView = 0;
        if (!isOnlyGrowth) real({ ...asked, top });
        onMoved();
      };
      Object.defineProperty(target, "scrollBy", {
        configurable: true,
        writable: true,
        value: scrollBy,
      });
      return () => {
        if (own === undefined) Reflect.deleteProperty(target, "scrollBy");
        else Object.defineProperty(target, "scrollBy", own);
      };
    },
  };
}
