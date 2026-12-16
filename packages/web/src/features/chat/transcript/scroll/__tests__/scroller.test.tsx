import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  coveredTop,
  maxScrollTop,
  scrollTopFor,
  scrollTopOf,
  scrollToTop,
  viewBottom,
  viewTop,
} from "../scroller";

/** jsdom has no layout: each element reports the box set here, by test id. */
const boxes = new Map<string, { top: number; bottom: number }>();

function box(id: string, top: number, bottom: number): HTMLElement {
  const element = document.createElement("div");
  element.dataset.testid = id;
  document.body.append(element);
  boxes.set(id, { top, bottom });
  return element;
}

function sized(element: HTMLElement, sizes: { scrollHeight: number; clientHeight: number }) {
  for (const [key, value] of Object.entries(sizes)) {
    Object.defineProperty(element, key, { configurable: true, value });
  }
}

beforeEach(() => {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const found = boxes.get(this.getAttribute("data-testid") ?? "") ?? { top: 0, bottom: 0 };
    return DOMRect.fromRect({ y: found.top, height: found.bottom - found.top });
  });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
  Object.defineProperty(window, "scrollY", { configurable: true, value: 1000 });
});

afterEach(() => {
  vi.restoreAllMocks();
  boxes.clear();
  document.body.replaceChildren();
});

describe("the window as the scroller (null)", () => {
  it("starts its view under the app header and ends at the window bottom", () => {
    document.body.innerHTML = `<header data-testid="header"></header>`;
    boxes.set("header", { top: 0, bottom: 56 });
    expect(viewTop(null)).toBe(56);
    expect(viewBottom(null)).toBe(800);
  });

  it("reads and drives the window scroll", () => {
    const scroll = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    sized(document.documentElement, { scrollHeight: 5000, clientHeight: 800 });
    expect(scrollTopOf(null)).toBe(1000);
    expect(maxScrollTop(null)).toBe(4200);
    scrollToTop(null, 300);
    expect(scroll).toHaveBeenCalledWith({ top: 300 });
  });

  it("puts an element `gap` px under the app header", () => {
    document.body.innerHTML = `<header data-testid="header"></header>`;
    boxes.set("header", { top: 0, bottom: 56 });
    const heading = box("heading", 640, 660);
    expect(scrollTopFor(null, heading, 8)).toBe(640 + 1000 - 56 - 8);
  });
});

/** The chat's sticky header, `height` px tall (jsdom reports 0 for every `offsetHeight`). */
function chatHeader(height: number, parent: HTMLElement = document.body): void {
  const bar = document.createElement("div");
  bar.setAttribute("data-top-bar", "");
  Object.defineProperty(bar, "offsetHeight", { configurable: true, value: height });
  parent.append(bar);
}

describe("the sticky chat header", () => {
  it("covers the window's view under the app header", () => {
    document.body.innerHTML = `<header data-testid="header"></header>`;
    boxes.set("header", { top: 0, bottom: 56 });
    chatHeader(49);
    expect(viewTop(null)).toBe(56 + 49);
    // A jump lands a row under both bars, measured from the window's top.
    expect(coveredTop(null)).toBe(56 + 49);
    const heading = box("heading", 640, 660);
    expect(scrollTopFor(null, heading, 8)).toBe(640 + 1000 - 56 - 49 - 8);
  });

  it("covers the top of an element scroller", () => {
    const card = box("card", 72, 860);
    chatHeader(49, card);
    expect(viewTop(card)).toBe(72 + 49);
    // Measured from the card's own top: only the chat header covers it.
    expect(coveredTop(card)).toBe(49);
  });
});

describe("an element as the scroller", () => {
  it("measures its view from its own box, not the window's", () => {
    const card = box("card", 72, 860);
    expect(viewTop(card)).toBe(72);
    expect(viewBottom(card)).toBe(860);
  });

  it("reads and drives its own scroll, never the window's", () => {
    const scroll = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    const card = box("card", 72, 860);
    sized(card, { scrollHeight: 4000, clientHeight: 788 });
    card.scrollTop = 250;
    expect(scrollTopOf(card)).toBe(250);
    expect(maxScrollTop(card)).toBe(4000 - 788);
    scrollToTop(card, 900);
    expect(card.scrollTop).toBe(900);
    expect(scroll).not.toHaveBeenCalled();
  });

  it("puts an element `gap` px under the scroller's top edge", () => {
    const card = box("card", 72, 860);
    card.scrollTop = 250;
    const heading = box("heading", 640, 660);
    expect(scrollTopFor(card, heading, 8)).toBe(640 - 72 + 250 - 8);
  });
});
