import { maxScrollTop, scrollTopOf, viewTop, type Scroller } from "./scroller";

const ITEM_LIST = '[data-testid="virtuoso-item-list"]';

/**
 * Shows a transcript as soon as it stands at its end. Virtuoso hides its rows
 * (`visibility: hidden`) while it opens at the last one, until 150 ms pass without a new row size,
 * and has no option for that. Its opening scroll also puts the last row at the view's bottom, under
 * the composer. So while the rows are hidden, or shown early by this, a `scrollTo` goes to the
 * scroller's end instead, and the rows show once they cover the view there.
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
  readonly show: () => void;
  /** Takes over the scroller's `scrollTo`; `onMoved` runs after each redirected scroll. */
  readonly attach: (onMoved: () => void) => () => void;
} {
  const rowsOf = () => list()?.querySelector<HTMLElement>(ITEM_LIST) ?? null;
  const show = () => {
    const rows = rowsOf();
    if (rows?.style.visibility !== "hidden" || !isAtEnd()) return;
    if (Math.abs(maxScrollTop(scroller) - scrollTopOf(scroller)) > 1) return;
    // The paddings stand in for rows that are not rendered.
    const first = rows.querySelector("[data-row-index]");
    if (first === null || Number.parseFloat(rows.style.paddingBottom || "0") > 0) return;
    const isWhole = Number.parseFloat(rows.style.paddingTop || "0") === 0;
    if (!isWhole && first.getBoundingClientRect().top > viewTop(scroller)) return;
    rows.style.visibility = "visible";
  };
  return {
    show,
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
        show();
      };
      Object.defineProperty(target, "scrollTo", {
        configurable: true,
        writable: true,
        value: scrollTo,
      });
      return () => {
        if (own === undefined) Reflect.deleteProperty(target, "scrollTo");
        else Object.defineProperty(target, "scrollTo", own);
      };
    },
  };
}
