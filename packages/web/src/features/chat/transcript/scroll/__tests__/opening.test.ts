import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createOpening } from "../opening";

let card: HTMLElement;
let rows: HTMLElement;
let rowTop: number;
let isAtEnd: boolean;
let detach: () => void;
let opening: ReturnType<typeof createOpening>;
const onMoved = vi.fn<() => void>();

/** A card showing 800 of 4000 px, with Virtuoso's list hidden while it opens. */
beforeEach(() => {
  card = document.createElement("div");
  rows = document.createElement("div");
  rows.dataset.testid = "virtuoso-item-list";
  rows.style.visibility = "hidden";
  rows.style.paddingTop = "2000px";
  const row = document.createElement("div");
  row.dataset.rowIndex = "9";
  rowTop = -100;
  row.getBoundingClientRect = () => DOMRect.fromRect({ y: rowTop, height: 900 });
  rows.append(row);
  card.append(rows);
  document.body.append(card);
  Object.defineProperty(card, "scrollHeight", { configurable: true, value: 4000 });
  Object.defineProperty(card, "clientHeight", { configurable: true, value: 800 });
  card.scrollTo = ((options: ScrollToOptions) => {
    card.scrollTop = options.top ?? 0;
  }) as typeof card.scrollTo;
  isAtEnd = true;
  onMoved.mockClear();
  opening = createOpening(
    card,
    () => card,
    () => isAtEnd,
  );
  detach = opening.attach(onMoved);
});

afterEach(() => {
  detach();
  document.body.replaceChildren();
});

describe("createOpening", () => {
  it("takes the opening scroll to the end and shows the rows there", () => {
    card.scrollTo({ top: 3086 });
    expect(card.scrollTop).toBe(3200);
    expect(rows.style.visibility).toBe("visible");
    expect(onMoved).toHaveBeenCalledOnce();

    // Virtuoso scrolls again when a row got its real size: the shown rows must not jump.
    card.scrollTo({ top: 3086 });
    expect(card.scrollTop).toBe(3200);
  });

  it("keeps the rows hidden while they do not cover the view, and shows them once they do", () => {
    rowTop = 300;
    card.scrollTo({ top: 3086 });
    expect(rows.style.visibility).toBe("hidden");
    rowTop = -100;
    rows.style.paddingBottom = "500px";
    opening.show();
    expect(rows.style.visibility).toBe("hidden");
    rows.style.paddingBottom = "0px";
    opening.show();
    expect(rows.style.visibility).toBe("visible");
  });

  it("leaves the scroll alone once the reader or a link moved the view", () => {
    isAtEnd = false;
    card.scrollTo({ top: 1000 });
    expect(card.scrollTop).toBe(1000);
    expect(rows.style.visibility).toBe("hidden");
  });

  it("leaves scrolls alone once Virtuoso is done, and gives `scrollTo` back", () => {
    rows.style.visibility = "";
    card.scrollTo({ top: 1000 });
    expect(card.scrollTop).toBe(1000);
    rows.style.visibility = "hidden";
    detach();
    card.scrollTo({ top: 500 });
    expect(card.scrollTop).toBe(500);
  });
});
