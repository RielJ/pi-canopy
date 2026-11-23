import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

// jsdom has no scrolling; the router's scroll restoration calls it.
window.scrollTo = () => {};
// Nor element scrolling; streamdown's code blocks and the transcript list call it.
Element.prototype.scrollTo = () => {};
// Nor `scrollIntoView`; the outline keeps its marked entry in view with it.
Element.prototype.scrollIntoView = () => {};

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
});
