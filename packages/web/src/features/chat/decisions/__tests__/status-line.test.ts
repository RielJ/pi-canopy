import { describe, expect, it } from "vitest";
import { statusSegments } from "../status-line";

const labels = (input: { proposals: number; queued: boolean }) =>
  statusSegments(input).map((segment) => [segment.target, segment.label]);

describe("statusSegments", () => {
  it("is empty when nothing waits in the chat", () => {
    expect(labels({ proposals: 0, queued: false })).toEqual([]);
  });

  it("counts proposals, then the queued message", () => {
    expect(labels({ proposals: 1, queued: false })).toEqual([["proposals", "1 proposal"]]);
    expect(labels({ proposals: 3, queued: true })).toEqual([
      ["proposals", "3 proposals"],
      ["queued", "1 queued"],
    ]);
  });
});
