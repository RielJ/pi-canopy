import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { suggestNext, useAheadThreads } from "../ahead-threads";
import type { ThreadContent } from "../layout";

const thread = (threadId: string): ThreadContent => ({ kind: "thread", rootId: "root", threadId });
const NEXT = ["a", "b", "c"].map(thread);
/** jsdom has no `requestIdleCallback`, so the page counts as idle after this long. */
const IDLE_MS = 1_500;

let takeBack: (() => void) | undefined;
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  act(() => takeBack?.());
  takeBack = undefined;
  vi.useRealTimers();
});

const suggest = (threads: readonly ThreadContent[]) =>
  act(() => {
    takeBack = suggestNext(threads);
  });
const idle = () => {
  act(() => {
    vi.advanceTimersByTime(IDLE_MS);
  });
};

function ahead(props: { kept: readonly ThreadContent[]; enabled: boolean }) {
  const { result, rerender } = renderHook(useAheadThreads, { initialProps: props });
  return { ids: () => result.current.map(({ threadId }) => threadId), rerender };
}

it("builds one chat each time the page is idle, and no more than two", () => {
  const { ids } = ahead({ kept: [], enabled: true });
  suggest(NEXT);
  expect(ids()).toEqual([]);
  idle();
  expect(ids()).toEqual(["a"]);
  idle();
  expect(ids()).toEqual(["a", "b"]);
  idle();
  expect(ids()).toEqual(["a", "b"]);
});

it("leaves out the chats that are mounted already", () => {
  const { ids } = ahead({ kept: [thread("a")], enabled: true });
  suggest(NEXT);
  idle();
  idle();
  expect(ids()).toEqual(["b", "c"]);
});

it("stops when the page that named them goes away", () => {
  const { ids } = ahead({ kept: [], enabled: true });
  suggest(NEXT);
  idle();
  act(() => takeBack?.());
  expect(ids()).toEqual([]);
  idle();
  expect(ids()).toEqual([]);
});

it("waits while the reader touches the page, which may be a tap that opens a chat", () => {
  const { ids } = ahead({ kept: [], enabled: true });
  suggest(NEXT);
  act(() => {
    vi.advanceTimersByTime(IDLE_MS - 100);
  });
  act(() => {
    window.dispatchEvent(new Event("pointerdown"));
  });
  idle();
  expect(ids()).toEqual([]);
  idle();
  expect(ids()).toEqual(["a"]);
});

it("builds nothing where chats are not kept", () => {
  const { ids } = ahead({ kept: [], enabled: false });
  suggest(NEXT);
  idle();
  expect(ids()).toEqual([]);
});
