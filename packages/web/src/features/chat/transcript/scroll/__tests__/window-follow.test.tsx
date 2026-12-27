import { act, render } from "@testing-library/react";
import { Activity, useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTranscriptNav, type TranscriptNav } from "../transcript-nav";
import { useWindowFollow } from "../window-follow";
import { takeWindowRestored } from "../window-restored";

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
  // `scrollTo(800)` below puts the list's end at the window's bottom: the page's own end, 9200.
  Object.defineProperty(document.documentElement, "scrollHeight", {
    configurable: true,
    value: 10_000,
  });
  // The page opens scrolled to its end; `scrollTo` below scrolls up from there.
  Object.defineProperty(window, "scrollY", { configurable: true, writable: true, value: 10_000 });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  boxes.clear();
  resize = undefined;
});

function List({ nav, scroller = null }: { nav: TranscriptNav; scroller?: HTMLElement | null }) {
  const list = useRef<HTMLDivElement>(null);
  useWindowFollow(list, nav, scroller);
  return (
    <>
      <header data-testid="header" />
      <div ref={list} data-testid="list">
        <div data-row-index="4" data-testid="row-4" />
        <div data-row-index="5" data-testid="row-5">
          <div className="chat-markdown">
            <h2 data-testid="h-0">h0</h2>
            <h2 data-testid="h-1">h1</h2>
          </div>
          <h3 data-testid="card-heading">card</h3>
        </div>
      </div>
    </>
  );
}

/** The reader takes hold of the page; only then does a scroll up let go of its end. */
function readerInput() {
  window.dispatchEvent(new Event("wheel"));
}

/** Scroll the window so the list ends at `listBottom`: a lower end is a scroll further down. */
function scrollTo(listBottom: number) {
  boxes.set("list", { top: listBottom - 2000, bottom: listBottom });
  window.scrollY = 10_000 - listBottom;
  act(() => {
    readerInput();
    window.dispatchEvent(new Event("scroll"));
  });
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

  it("lets go when the reply grows before the reader's scroll up is reported", () => {
    const scroll = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    render(<List nav={createTranscriptNav()} />);
    scrollTo(800);

    // The wheel has moved the page, but its scroll event has not been dispatched yet.
    readerInput();
    window.scrollY = 9196;
    act(() => resize?.());
    expect(scroll).not.toHaveBeenCalled();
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
    expect(nav.store.getState()).toMatchObject({
      topRow: 5,
      headingsAbove: 0,
      atBottom: false,
      // Row 5 runs past the window's bottom (768); row 4 is the last that ends above it.
      bottomRow: 4,
    });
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

describe("useWindowFollow in a chat that is hidden and shown again", () => {
  function open() {
    const scroll = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    const nav = createTranscriptNav();
    const page = (mode: "visible" | "hidden") => (
      <Activity mode={mode}>
        <List nav={nav} />
      </Activity>
    );
    const view = render(page("visible"));
    return {
      scroll,
      hide: () => view.rerender(page("hidden")),
      show: () => view.rerender(page("visible")),
    };
  }

  it("goes back to where the reader left it, whatever the window showed meanwhile", () => {
    const { scroll, hide, show } = open();
    scrollTo(1400);
    hide();
    window.scrollY = 0;
    act(() => {
      window.dispatchEvent(new Event("scroll"));
      resize?.();
    });
    expect(scroll).not.toHaveBeenCalled();

    show();
    expect(scroll.mock.calls).toEqual([[{ top: 10_000 - 1400 }]]);
    // The first measurement after it shows must not take the reader to the end.
    act(() => resize?.());
    expect(scroll).toHaveBeenCalledTimes(1);
  });

  it("goes to the end if the reader left it there, also when it grew meanwhile", () => {
    const { scroll, hide, show } = open();
    scrollTo(800);
    hide();
    window.scrollY = 0;
    Object.defineProperty(document.documentElement, "scrollHeight", {
      configurable: true,
      value: 12_000,
    });
    show();
    expect(scroll.mock.calls).toEqual([[{ top: 12_000 - 800 }]]);
  });

  it("asks the router to leave the window alone once, and only on a repeat visit", () => {
    takeWindowRestored();
    const { hide, show } = open();
    expect(takeWindowRestored()).toBe(false);
    hide();
    expect(takeWindowRestored()).toBe(false);
    show();
    expect(takeWindowRestored()).toBe(true);
    expect(takeWindowRestored()).toBe(false);
  });
});

describe("useWindowFollow in the chat card (lg+)", () => {
  /** The card: its view is 100..900 in the viewport; it scrolls 4000 px of content. */
  function card(): HTMLElement {
    const element = document.createElement("div");
    element.dataset.testid = "card";
    document.body.append(element);
    boxes.set("card", { top: 100, bottom: 900 });
    Object.defineProperty(element, "scrollHeight", { configurable: true, value: 4000 });
    Object.defineProperty(element, "clientHeight", { configurable: true, value: 800 });
    return element;
  }

  function scrollCard(scroller: HTMLElement, listBottom: number) {
    boxes.set("list", { top: listBottom - 2000, bottom: listBottom });
    act(() => {
      scroller.dispatchEvent(new Event("scroll"));
    });
  }

  afterEach(() => document.body.replaceChildren());

  it("takes the card's bottom on resize while the list's end shows in it, never the window's", () => {
    const scroll = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    const scroller = card();
    scroller.scrollTop = 3200;
    render(<List nav={createTranscriptNav()} scroller={scroller} />);

    // The list ends above the pinned composer, inside the card's view: stuck.
    scrollCard(scroller, 820);
    act(() => resize?.());
    expect(scroller.scrollTop).toBe(4000 - 800);

    // Scrolled up: the list ends far below the card's bottom edge.
    readerInput();
    scroller.scrollTop = 1000;
    scrollCard(scroller, 1600);
    act(() => resize?.());
    expect(scroller.scrollTop).toBe(1000);
    expect(scroll).not.toHaveBeenCalled();
  });

  /** The sticky composer (154 px: a queued message and the open-branch note) covers 746..900. */
  function composer(scroller: HTMLElement) {
    const form = document.createElement("form");
    form.setAttribute("aria-label", "Message");
    form.dataset.testid = "composer";
    scroller.append(form);
    boxes.set("composer", { top: 746, bottom: 900 });
  }

  it("lets go once scrolled up past the composer's top, though the list still ends inside the view", () => {
    const scroller = card();
    composer(scroller);
    render(<List nav={createTranscriptNav()} scroller={scroller} />);

    // At the end: the list ends where the composer starts.
    scroller.scrollTop = 3200;
    scrollCard(scroller, 746);
    act(() => resize?.());
    expect(scroller.scrollTop).toBe(3200);

    // One wheel tick up: the list's end is still above the card's bottom, under the composer.
    readerInput();
    scroller.scrollTop = 3100;
    scrollCard(scroller, 846);
    // Rows above the old view render as the reader moves up, which resizes the content.
    act(() => resize?.());
    expect(scroller.scrollTop).toBe(3100);
  });

  it("lets go on a few px up, and follows again once the reader is back at the end", () => {
    const scroller = card();
    composer(scroller);
    render(<List nav={createTranscriptNav()} scroller={scroller} />);
    scroller.scrollTop = 3200;
    scrollCard(scroller, 746);

    // A trackpad's small step: the end is still within 32 px when the next line arrives.
    readerInput();
    scroller.scrollTop = 3197;
    scrollCard(scroller, 749);
    act(() => resize?.());
    expect(scroller.scrollTop).toBe(3197);

    scroller.scrollTop = 3200;
    scrollCard(scroller, 746);
    Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 4100 });
    act(() => resize?.());
    expect(scroller.scrollTop).toBe(3300);
  });

  it("lets go on a small step up in the same frame as its own scroll to the end", () => {
    const scroller = card();
    composer(scroller);
    scroller.scrollTop = 3170;
    render(<List nav={createTranscriptNav()} scroller={scroller} />);
    readerInput();
    // One scroll event reports both: the follow to 3200, then the reader's 3 px.
    act(() => resize?.());
    scroller.scrollTop = 3197;
    scrollCard(scroller, 749);
    act(() => resize?.());
    expect(scroller.scrollTop).toBe(3197);
  });

  it("measures the end against an open card, which takes the composer's place", () => {
    const nav = createTranscriptNav();
    const scroller = card();
    const bar = document.createElement("div");
    bar.setAttribute("data-composer-slot", "");
    bar.dataset.testid = "composer";
    scroller.append(bar);
    boxes.set("composer", { top: 660, bottom: 900 });
    scroller.scrollTop = 3200;
    render(<List nav={nav} scroller={scroller} />);
    readerInput();
    scroller.scrollTop = 3000;
    scrollCard(scroller, 860);
    // Back down, but still 100 px short of the end: the rest is under the card.
    scroller.scrollTop = 3100;
    scrollCard(scroller, 760);
    act(() => resize?.());
    expect(scroller.scrollTop).toBe(3100);
    expect(nav.store.getState().atBottom).toBe(false);
  });

  it("stays stuck when the list's end moves down without the reader scrolling up", () => {
    const scroller = card();
    composer(scroller);
    render(<List nav={createTranscriptNav()} scroller={scroller} />);
    // Virtuoso opens at the last row (scrolling down), its end under the composer's spot.
    scroller.scrollTop = 3000;
    scrollCard(scroller, 900);
    act(() => resize?.());
    expect(scroller.scrollTop).toBe(4000 - 800);
  });

  it("stays stuck when the list itself scrolls up while it opens", () => {
    const nav = createTranscriptNav();
    const scroller = card();
    composer(scroller);
    render(<List nav={nav} scroller={scroller} />);
    scroller.scrollTop = 3200;
    scrollCard(scroller, 746);
    // Virtuoso then aligns its last row with the card's bottom, under the composer.
    scroller.scrollTop = 3086;
    scrollCard(scroller, 860);
    expect(nav.store.getState().atBottom).toBe(true);
    act(() => resize?.());
    expect(scroller.scrollTop).toBe(3200);
  });

  it("lets go when a link jumps to a row, without the reader's input", () => {
    const nav = createTranscriptNav();
    const scroller = card();
    composer(scroller);
    render(<List nav={nav} scroller={scroller} />);
    scroller.scrollTop = 3200;
    scrollCard(scroller, 746);
    nav.scrollToRow(4);
    scroller.scrollTop = 1000;
    scrollCard(scroller, 2946);
    act(() => resize?.());
    expect(scroller.scrollTop).toBe(1000);
  });

  it("ignores the window's scroll and reads the top row under the card's top edge", () => {
    const nav = createTranscriptNav();
    const scroller = card();
    scroller.scrollTop = 3200;
    render(<List nav={nav} scroller={scroller} />);
    // The app header ends at 56, the card's view at 100: row 4 ends between them.
    boxes.set("header", { top: 0, bottom: 56 });
    boxes.set("row-4", { top: -500, bottom: 80 });
    boxes.set("row-5", { top: 80, bottom: 1000 });
    boxes.set("h-0", { top: 300, bottom: 320 });

    boxes.set("list", { top: -1000, bottom: 1000 });
    act(() => {
      window.dispatchEvent(new Event("scroll"));
    });
    expect(nav.store.getState()).toMatchObject({ topRow: 0, headingsAbove: 0, atBottom: true });

    readerInput();
    scroller.scrollTop = 3000;
    scrollCard(scroller, 1000);
    expect(nav.store.getState()).toMatchObject({
      topRow: 5,
      headingsAbove: 0,
      atBottom: false,
      // Row 5 runs past the window's bottom (768); row 4 is the last that ends above it.
      bottomRow: 4,
    });
  });
});
