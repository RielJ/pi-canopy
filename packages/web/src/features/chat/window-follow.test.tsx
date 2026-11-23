import { act, render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTranscriptNav, type TranscriptNav } from "./transcript-nav";
import { useWindowFollow } from "./window-follow";

/** jsdom has no layout: each element reports the box set here, by test id. */
const boxes = new Map<string, { top: number; bottom: number }>();
let resize: (() => void) | undefined;

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resize = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const box = boxes.get(this.getAttribute("data-testid") ?? "") ?? { top: 0, bottom: 0 };
    return DOMRect.fromRect({ y: box.top, height: box.bottom - box.top });
  });
  // Runs the frame at once; returns 0 so the hook, whose frame already ran, can schedule again.
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    callback(0);
    return 0;
  });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  boxes.clear();
  resize = undefined;
});

function List({ nav }: { nav: TranscriptNav }) {
  const list = useRef<HTMLDivElement>(null);
  useWindowFollow(list, nav);
  return (
    <>
      <header data-testid="header" />
      <div ref={list} data-testid="list">
        <div data-row-index="4" data-testid="row-4" />
        <div data-row-index="5" data-testid="row-5">
          <div className="chat-markdown">
            <h2 data-testid="h-0" />
            <h2 data-testid="h-1" />
          </div>
          <h3 data-testid="card-heading" />
        </div>
      </div>
    </>
  );
}

function scrollTo(listBottom: number) {
  boxes.set("list", { top: listBottom - 2000, bottom: listBottom });
  act(() => window.dispatchEvent(new Event("scroll")));
}

describe("useWindowFollow", () => {
  it("takes the page bottom on resize while the list's end is in view, and stops once scrolled up", () => {
    const scroll = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    render(<List nav={createTranscriptNav()} />);

    // Virtuoso's `LAST`/`end` puts the list end at the window bottom: still at the bottom.
    scrollTo(800);
    act(() => resize?.());
    expect(scroll).toHaveBeenCalledTimes(1);

    scrollTo(1400);
    act(() => resize?.());
    expect(scroll).toHaveBeenCalledTimes(1);
  });

  it("reports the first row showing below the header, not the first rendered one", () => {
    const nav = createTranscriptNav();
    render(<List nav={nav} />);
    boxes.set("header", { top: 0, bottom: 56 });
    boxes.set("row-4", { top: -500, bottom: 40 });
    boxes.set("row-5", { top: 40, bottom: 900 });
    boxes.set("h-0", { top: 300, bottom: 320 });
    boxes.set("h-1", { top: 600, bottom: 620 });

    scrollTo(900);
    expect(nav.store.getState()).toEqual({ topRow: 5, headingsAbove: 0, atBottom: false });
    scrollTo(820);
    expect(nav.store.getState().atBottom).toBe(true);
  });

  it("counts the top row's markdown headings that have reached the header, not a card's", () => {
    const nav = createTranscriptNav();
    render(<List nav={nav} />);
    boxes.set("header", { top: 0, bottom: 56 });
    boxes.set("row-4", { top: -900, bottom: 20 });
    boxes.set("row-5", { top: 20, bottom: 2000 });
    boxes.set("card-heading", { top: -10, bottom: 0 });
    boxes.set("h-0", { top: -200, bottom: -180 });
    boxes.set("h-1", { top: 400, bottom: 420 });
    scrollTo(2000);
    expect(nav.store.getState()).toMatchObject({ topRow: 5, headingsAbove: 1 });

    // A heading just below the header, where a jump to it leaves it, counts as reached.
    boxes.set("h-1", { top: 70, bottom: 90 });
    scrollTo(2000);
    expect(nav.store.getState()).toMatchObject({ topRow: 5, headingsAbove: 2 });
  });
});
