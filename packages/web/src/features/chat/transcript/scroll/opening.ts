import { maxScrollTop, scrollTopOf, viewBottom, viewTop, type Scroller } from "./scroller";

const ITEM_LIST = '[data-testid="virtuoso-item-list"]';

/** The rows' place if they stand at the scroller's end and cover the view, else undefined. */
function placeAtEnd(scroller: Scroller, rows: HTMLElement): string | undefined {
  const top = scrollTopOf(scroller);
  if (Math.abs(maxScrollTop(scroller) - top) > 1) return undefined;
  const rendered = rows.querySelectorAll<HTMLElement>("[data-row-index]");
  const first = rendered[0];
  const last = rendered[rendered.length - 1];
  if (first === undefined || last === undefined) return undefined;
  // The paddings stand in for rows that are not rendered.
  if (Number.parseFloat(rows.style.paddingBottom || "0") > 0) return undefined;
  const firstTop = first.getBoundingClientRect().top;
  if (first.dataset.rowIndex !== "0") {
    // Virtuoso first renders a few rows without paddings, only to measure them.
    if (Number.parseFloat(rows.style.paddingTop || "0") === 0) return undefined;
    if (firstTop > viewTop(scroller)) return undefined;
  }
  const { bottom } = last.getBoundingClientRect();
  if (bottom <= viewTop(scroller) || bottom > viewBottom(scroller) + 1) return undefined;
  return [top, firstTop, bottom, rendered.length].join();
}

/**
 * Shows a transcript as soon as it stands still at its end. Virtuoso hides its rows
 * (`visibility: hidden`) while it opens at the last one, until 150 ms pass without a new row size,
 * and has no option for that. Its opening scroll also puts the last row at the view's bottom, under
 * the composer. So while the rows are hidden, or shown early by this, a `scrollTo` goes to the
 * scroller's end instead, and the rows show once two frames in a row find them in the same place
 * there. One frame is not enough: rows that just rendered can still get another size.
 *
 * The rows' own `visibility` is the state: "hidden" while Virtuoso opens, "visible" when shown
 * early, and empty once Virtuoso is done, because React then removes it.
 */
export function createOpening(
  scroller: Scroller,
  list: () => HTMLElement | null,
  /** False once the reader or a link moved the view: then Virtuoso opens in its own way. */
  isAtEnd: () => boolean,
): {
  /** Something moved: look from the next frame on whether the rows can show. */
  readonly check: () => void;
  /** Takes over the scroller's `scrollTo`; `onMoved` runs after each redirected scroll. */
  readonly attach: (onMoved: () => void) => () => void;
} {
  const rowsOf = () => list()?.querySelector<HTMLElement>(ITEM_LIST) ?? null;
  let frame = 0;
  let lastPlace: string | undefined;
  const look = () => {
    frame = 0;
    const rows = rowsOf();
    if (rows?.style.visibility !== "hidden" || !isAtEnd()) return;
    const place = placeAtEnd(scroller, rows);
    if (place !== undefined && place === lastPlace) {
      rows.style.visibility = "visible";
      return;
    }
    lastPlace = place;
    check();
  };
  const check = () => {
    if (frame === 0 && rowsOf()?.style.visibility === "hidden") frame = requestAnimationFrame(look);
  };
  return {
    check,
    attach(onMoved) {
      const target: Pick<Window, "scrollTo"> = scroller ?? window;
      const own = Object.getOwnPropertyDescriptor(target, "scrollTo");
      const real = target.scrollTo.bind(target) as (options?: ScrollToOptions) => void;
      const scrollTo = (options?: ScrollToOptions | number, y?: number) => {
        const asked = typeof options === "number" ? { left: options, top: y ?? 0 } : options;
        const isOpening = (rowsOf()?.style.visibility ?? "") !== "";
        if (!isOpening || !isAtEnd()) return real(asked);
        real({ ...asked, top: maxScrollTop(scroller) });
        onMoved();
        check();
      };
      Object.defineProperty(target, "scrollTo", {
        configurable: true,
        writable: true,
        value: scrollTo,
      });
      return () => {
        cancelAnimationFrame(frame);
        frame = 0;
        if (own === undefined) Reflect.deleteProperty(target, "scrollTo");
        else Object.defineProperty(target, "scrollTo", own);
      };
    },
  };
}
