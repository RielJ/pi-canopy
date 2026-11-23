import { describe, expect, it } from "vitest";
import { completingFrom, completionFailuresFrom } from "./run-tracker";

describe("completingFrom (canopy.completions)", () => {
  it("lists the threads with an active completion turn", () => {
    expect([...completingFrom({ active: { "4": "req-1", "9": "req-2" } })]).toEqual(["4", "9"]);
  });

  it("is empty for a missing or malformed value", () => {
    expect(completingFrom(undefined).size).toBe(0);
    expect(completingFrom({ active: { "4": 1 } }).size).toBe(0);
  });
});

describe("completionFailuresFrom (canopy.completions, §12.3)", () => {
  it("maps each failed completion turn to its error", () => {
    const value = { active: {}, failed: { "4": { requestId: "req-1", error: "no summary" } } };
    expect([...completionFailuresFrom(value)]).toEqual([["4", "no summary"]]);
  });

  it("reads a document written before `failed` existed, and ignores malformed values", () => {
    expect(completionFailuresFrom({ active: { "4": "req-1" } }).size).toBe(0);
    expect(completionFailuresFrom(undefined).size).toBe(0);
  });
});
