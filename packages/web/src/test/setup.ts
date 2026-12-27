import { setImmediate as nextTurn } from "node:timers/promises";
import "@testing-library/jest-dom/vitest";
import { cleanup, configure } from "@testing-library/react";
import { afterAll, afterEach } from "vitest";

// findBy*/waitFor default to 1 s. A full app render (router, lazy routes, Shiki) can take longer
// when the suite runs beside other work on this machine, which made tests fail at random.
configure({ asyncUtilTimeout: 5_000 });

// jsdom has no scrolling; the router's scroll restoration calls it.
window.scrollTo = () => {};
// Nor element scrolling; streamdown's code blocks and the transcript list call it.
Element.prototype.scrollTo = () => {};
// Nor `scrollIntoView`; the outline keeps its marked entry in view with it.
Element.prototype.scrollIntoView = () => {};
// Nor an element's `scrollBy`; the transcript wraps the one its list scrolls with.
Element.prototype.scrollBy = () => {};
// Nor pointer capture; Radix Select calls it when a pointer opens the list.
Element.prototype.hasPointerCapture = () => false;
Element.prototype.releasePointerCapture = () => {};
// Nor `ResizeObserver`; cmdk measures its list with it (Add project opens on `/` with no project).
// Tests that need sizes stub their own with `vi.stubGlobal`.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
});

// React may still have work queued with `setImmediate`. After the file jsdom goes away, and that work
// would fail the run with "window is not defined".
afterAll(async () => {
  await nextTurn();
  await nextTurn();
});
