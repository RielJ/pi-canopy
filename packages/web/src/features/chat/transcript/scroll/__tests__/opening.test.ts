import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createOpening } from "../opening";

let card: HTMLElement;
let rows: HTMLElement;
let row: HTMLElement;
let rowBox: { y: number; height: number };
let isAtEnd: boolean;
let detach: () => void;
let opening: ReturnType<typeof createOpening>;
const onMoved = vi.fn<() => void>();

function frames(count: number): void {
  for (let i = 0; i < count; i += 1) vi.advanceTimersToNextFrame();
}

/** A card showing 800 of 4000 px, with Virtuoso's list hidden while it opens. */
beforeEach(() => {
  vi.useFakeTimers();
  card = document.createElement("div");
  card.getBoundingClientRect = () => DOMRect.fromRect({ y: 0, height: 800 });
  rows = document.createElement("div");
  rows.dataset.testid = "virtuoso-item-list";
  rows.style.visibility = "hidden";
  rows.style.paddingTop = "2000px";
  row = document.createElement("div");
  row.dataset.rowIndex = "9";
  rowBox = { y: -200, height: 900 };
  row.getBoundingClientRect = () => DOMRect.fromRect(rowBox);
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
  vi.useRealTimers();
});

describe("createOpening", () => {
  it("takes the opening scroll to the end and shows the rows there", () => {
    card.scrollTo({ top: 3086 });
    expect(card.scrollTop).toBe(3200);
    expect(onMoved).toHaveBeenCalledOnce();
    frames(2);
    expect(rows.style.visibility).toBe("visible");

    // Virtuoso scrolls again when a row got its real size: the shown rows must not jump.
    card.scrollTo({ top: 3086 });
    expect(card.scrollTop).toBe(3200);
  });

  it("waits until the rows stand still for a frame", () => {
    card.scrollTo({ top: 3086 });
    for (const y of [-150, -180, -210]) {
      rowBox = { y, height: 900 };
      frames(1);
      expect(rows.style.visibility).toBe("hidden");
    }
    frames(1);
    expect(rows.style.visibility).toBe("visible");
  });

  it.each([
    ["the rows start below the view's top", () => (rowBox = { y: 300, height: 400 })],
    ["the last row ends above the view", () => (rowBox = { y: -7957, height: 1005 })],
    ["the last row ends below the view", () => (rowBox = { y: 6, height: 870 })],
    ["rows below are not rendered", () => (rows.style.paddingBottom = "500px")],
    ["Virtuoso only measures some rows", () => (rows.style.paddingTop = "0px")],
    ["there are no rows", () => row.remove()],
  ])("keeps the rows hidden while %s", (_, arrange) => {
    arrange();
    card.scrollTo({ top: 3086 });
    frames(5);
    expect(rows.style.visibility).toBe("hidden");
  });

  it("shows a short transcript, which Virtuoso does not scroll", () => {
    Object.defineProperty(card, "scrollHeight", { configurable: true, value: 800 });
    rows.style.paddingTop = "0px";
    row.dataset.rowIndex = "0";
    rowBox = { y: 100, height: 200 };
    opening.check();
    frames(2);
    expect(rows.style.visibility).toBe("visible");
  });

  it("leaves the scroll alone once the reader or a link moved the view", () => {
    isAtEnd = false;
    card.scrollTo({ top: 1000 });
    expect(card.scrollTop).toBe(1000);
    frames(3);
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
