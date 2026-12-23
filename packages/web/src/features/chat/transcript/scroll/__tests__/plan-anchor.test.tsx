import { planAnchorId } from "@/features/plans/plan-card";
import { pendingPlan } from "@/mocks/plans-mock";
import { assistantRow, toolCall } from "@/mocks/row-builder";
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { planIdFromHash, planScrollTop, toolCallRow, usePlanAnchor } from "../plan-anchor";
import type { TranscriptRow } from "../../transcript-model";
import { createTranscriptNav, type TranscriptNav } from "../transcript-nav";

/** An element at `top`/`bottom` in the viewport. */
function placed(tag: string, rect: { top: number; bottom: number }, id?: string): HTMLElement {
  const element = document.createElement(tag);
  if (id !== undefined) element.id = id;
  element.getBoundingClientRect = () =>
    DOMRect.fromRect({ x: 0, y: rect.top, width: 390, height: rect.bottom - rect.top });
  document.body.append(element);
  return element;
}

function page({ scrollY, scrollHeight }: { scrollY: number; scrollHeight: number }) {
  vi.spyOn(window, "scrollY", "get").mockReturnValue(scrollY);
  vi.spyOn(document.documentElement, "scrollHeight", "get").mockReturnValue(scrollHeight);
  vi.spyOn(window, "innerHeight", "get").mockReturnValue(844);
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe("planScrollTop", () => {
  it("puts the card's top 8px below the sticky header", () => {
    placed("header", { top: 0, bottom: 56 });
    page({ scrollY: 3000, scrollHeight: 6000 });
    const card = placed("div", { top: -1200, bottom: -900 });
    // 3000 - 1200 is the card's page top; minus the 56px header and the 8px gap.
    expect(planScrollTop(card)).toBe(1736);
  });

  it("clamps to the page", () => {
    page({ scrollY: 0, scrollHeight: 1000 });
    expect(planScrollTop(placed("div", { top: 4, bottom: 60 }))).toBe(0);
    expect(planScrollTop(placed("div", { top: 900, bottom: 960 }))).toBe(156);
  });

  it("puts the card's top 8px below the chat card's top edge when the card scrolls (lg+)", () => {
    placed("header", { top: 0, bottom: 56 });
    const scroller = placed("div", { top: 73, bottom: 884 });
    scroller.scrollTop = 3000;
    Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 6000 });
    Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 811 });
    const card = placed("div", { top: -1200, bottom: -900 });
    // The window's scroll and the app header play no part: 3000 - 1200 - 73 - 8.
    page({ scrollY: 500, scrollHeight: 900 });
    expect(planScrollTop(card, scroller)).toBe(1719);
    expect(planScrollTop(placed("div", { top: 9000, bottom: 9100 }), scroller)).toBe(6000 - 811);
  });
});

describe("usePlanAnchor", () => {
  it("scrolls to the row, then aligns the card below the header, from the bottom", () => {
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
    placed("header", { top: 0, bottom: 56 });
    // Pinned to the bottom of a long page, the card far above the view.
    page({ scrollY: 5156, scrollHeight: 6000 });
    placed("div", { top: -4000, bottom: -3700 }, planAnchorId("p1"));
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    const scrollToRow = vi.fn<(row: number) => void>();
    const nav: TranscriptNav = { ...createTranscriptNav(), scrollToRow };
    const plans = [pendingPlan({ id: "p1", toolCallId: "c2" })];
    const rows = [assistant(1, ["c1"]), assistant(2, ["c2"])];

    renderHook(() => usePlanAnchor({ rows, plans, nav, hash: "#plan-p1" }));
    expect(scrollToRow).toHaveBeenCalledWith(1);

    vi.advanceTimersToNextFrame();
    expect(scrollTo).toHaveBeenCalledWith({ top: 5156 - 4000 - 56 - 8 });
  });

  it("aligns the card in the chat card's scroll, not the window's, from lg up", () => {
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
    placed("header", { top: 0, bottom: 56 });
    const scroller = placed("div", { top: 73, bottom: 884 });
    scroller.scrollTop = 5189;
    Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 6000 });
    Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 811 });
    scroller.append(placed("div", { top: -4000, bottom: -3700 }, planAnchorId("p1")));
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    const nav: TranscriptNav = {
      ...createTranscriptNav(),
      scrollToRow: vi.fn<(row: number) => void>(),
    };
    const plans = [pendingPlan({ id: "p1", toolCallId: "c2" })];
    const rows = [assistant(1, ["c1"]), assistant(2, ["c2"])];

    renderHook(() => usePlanAnchor({ rows, plans, nav, hash: "#plan-p1", scroller }));
    vi.advanceTimersToNextFrame();
    expect(scroller.scrollTop).toBe(5189 - 4000 - 73 - 8);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("brings in the last row for a pending plan, whose card draws under it", () => {
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
    const nav: TranscriptNav = {
      ...createTranscriptNav(),
      scrollToRow: vi.fn<(row: number) => void>(),
    };
    const plans = [pendingPlan({ id: "p1", toolCallId: "c1" })];
    const rows = [assistant(1, ["c1"]), assistant(2, ["c2"]), assistant(3, [])];

    renderHook(() => usePlanAnchor({ rows, plans, nav, hash: "#plan-p1" }));
    expect(nav.scrollToRow).toHaveBeenCalledWith(2);
  });
});

function assistant(seq: number, callIds: string[]): TranscriptRow {
  return assistantRow({
    seq,
    parts: callIds.map((id) => toolCall({ id, name: "propose_threads", args: {} })),
  });
}

describe("planIdFromHash", () => {
  it("reads the plan id with or without '#'", () => {
    expect(planIdFromHash("plan-abc")).toBe("abc");
    expect(planIdFromHash("#plan-abc")).toBe("abc");
    expect(planIdFromHash("other")).toBeUndefined();
    expect(planIdFromHash("")).toBeUndefined();
  });
});

describe("toolCallRow", () => {
  it("finds the row whose message holds the call", () => {
    const rows: TranscriptRow[] = [
      { kind: "gap", key: "gap-1", seq: 1, before: "u1", after: "a2" },
      assistant(2, ["c1"]),
      assistant(3, ["c2", "c3"]),
    ];
    expect(toolCallRow(rows, "c3")).toBe(2);
    expect(toolCallRow(rows, "missing")).toBe(-1);
  });
});
