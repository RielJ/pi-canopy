import { render } from "@testing-library/react";
import type { VirtuosoHandle } from "react-virtuoso";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTranscriptNav, withRowIndexes } from "../transcript-nav";

/** jsdom has no layout: each element reports the box set here, by test id. */
const boxes = new Map<string, number>();

beforeEach(() => {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const top = boxes.get(this.getAttribute("data-testid") ?? "") ?? 0;
    return DOMRect.fromRect({ y: top, height: 20 });
  });
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    callback(0);
    return 0;
  });
  Object.defineProperty(window, "scrollY", { configurable: true, value: 1000 });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  boxes.clear();
});

describe("createTranscriptNav", () => {
  it("scrolls to the heading itself, under the sticky bars, not to its message's start", () => {
    render(
      <>
        <header data-testid="header" />
        <div data-row-key="m2">
          <h3 data-testid="card-heading">Fork</h3>
          <div className="chat-markdown">
            <h2 data-testid="h-0">Plan</h2>
            <h2 data-testid="h-1">Step two</h2>
          </div>
        </div>
      </>,
    );
    // The header's box is 0..20: the bars end at 20.
    boxes.set("h-1", 640);
    const scrollToIndex = vi.fn<VirtuosoHandle["scrollToIndex"]>();
    const scroll = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    const nav = createTranscriptNav();
    const handle: VirtuosoHandle = {
      autoscrollToBottom: vi.fn<VirtuosoHandle["autoscrollToBottom"]>(),
      getState: vi.fn<VirtuosoHandle["getState"]>(),
      scrollBy: vi.fn<VirtuosoHandle["scrollBy"]>(),
      scrollIntoView: vi.fn<VirtuosoHandle["scrollIntoView"]>(),
      scrollTo: vi.fn<VirtuosoHandle["scrollTo"]>(),
      scrollToIndex,
    };
    nav.attach(handle);

    nav.scrollToHeading({ row: 1, key: "m2", index: 1 });

    // The row comes into the rendered range first, then the page moves to the heading.
    expect(scrollToIndex).toHaveBeenCalledWith(expect.objectContaining({ index: 1 }));
    expect(scroll).toHaveBeenLastCalledWith({ top: 640 + 1000 - 20 - 8 });
  });

  it("scrolls the chat card, not the window, once a card scroller is attached (lg+)", () => {
    render(
      <>
        <header data-testid="header" />
        <div data-testid="card">
          <div data-row-key="m2">
            <div className="chat-markdown">
              <h2 data-testid="h-0">Plan</h2>
            </div>
          </div>
        </div>
      </>,
    );
    const card = document.querySelector<HTMLElement>("[data-testid=card]");
    if (card === null) throw new Error("no card");
    // The card's view starts at 72; it is scrolled 300 px of its 5000.
    boxes.set("card", 72);
    boxes.set("h-0", 640);
    card.scrollTop = 300;
    Object.defineProperty(card, "scrollHeight", { configurable: true, value: 5000 });
    Object.defineProperty(card, "clientHeight", { configurable: true, value: 800 });
    const scroll = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    const scrollToIndex = vi.fn<VirtuosoHandle["scrollToIndex"]>();
    const nav = createTranscriptNav();
    nav.attach({
      autoscrollToBottom: vi.fn<VirtuosoHandle["autoscrollToBottom"]>(),
      getState: vi.fn<VirtuosoHandle["getState"]>(),
      scrollBy: vi.fn<VirtuosoHandle["scrollBy"]>(),
      scrollIntoView: vi.fn<VirtuosoHandle["scrollIntoView"]>(),
      scrollTo: vi.fn<VirtuosoHandle["scrollTo"]>(),
      scrollToIndex,
    });
    nav.attachScroller(card);

    nav.scrollToHeading({ row: 1, key: "m2", index: 0 });
    // The card's top edge is the view's top: no app-header offset.
    expect(scrollToIndex).toHaveBeenCalledWith(expect.objectContaining({ index: 1, offset: 0 }));
    expect(card.scrollTop).toBe(640 - 72 + 300 - 8);

    nav.scrollToLatest();
    expect(card.scrollTop).toBe(5000 - 800);
    expect(scroll).not.toHaveBeenCalled();
  });

  it("scrolls by row index when activity groups hold several rows (FR-30a)", () => {
    const scrollToIndex = vi.fn<VirtuosoHandle["scrollToIndex"]>();
    const handle: VirtuosoHandle = {
      autoscrollToBottom: vi.fn<VirtuosoHandle["autoscrollToBottom"]>(),
      getState: vi.fn<VirtuosoHandle["getState"]>(),
      scrollBy: vi.fn<VirtuosoHandle["scrollBy"]>(),
      scrollIntoView: vi.fn<VirtuosoHandle["scrollIntoView"]>(),
      scrollTo: vi.fn<VirtuosoHandle["scrollTo"]>(),
      scrollToIndex,
    };
    // Rows 1-4 are one group: item 1. Row 5 is item 2.
    const itemOfRow = [0, 1, 1, 1, 1, 2];
    const nav = createTranscriptNav();
    nav.attach(withRowIndexes(handle, (row) => itemOfRow[row] ?? row));

    nav.scrollToRow(5);
    expect(scrollToIndex).toHaveBeenLastCalledWith(expect.objectContaining({ index: 2 }));
    nav.scrollToRow(3);
    expect(scrollToIndex).toHaveBeenLastCalledWith(expect.objectContaining({ index: 1 }));
  });
});
