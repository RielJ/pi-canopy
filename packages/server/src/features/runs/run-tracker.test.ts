import { describe, expect, it } from "vitest";
import { completingFrom } from "./run-tracker";

describe("completingFrom (canopy.completions)", () => {
  it("lists the threads with an active completion turn", () => {
    expect([...completingFrom({ active: { "4": "req-1", "9": "req-2" } })]).toEqual(["4", "9"]);
  });

  it("is empty for a missing or malformed value", () => {
    expect(completingFrom(undefined).size).toBe(0);
    expect(completingFrom({ active: { "4": 1 } }).size).toBe(0);
  });
});
