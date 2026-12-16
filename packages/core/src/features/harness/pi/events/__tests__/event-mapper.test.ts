import { describe, expect, it } from "vitest";
import { appended } from "../event-mapper";

describe("appended: what a bash partial result adds", () => {
  it("is the new end while the output grows as a prefix", () => {
    expect(appended("a\nb", "a\nb\nc")).toBe("\nc");
    expect(appended("", "a")).toBe("a");
  });

  it("is the lines after the overlap once pi sends a sliding tail", () => {
    // pi keeps the last lines: "a" fell off, "d" and "e" are new.
    expect(appended("a\nb\nc", "b\nc\nd\ne")).toBe("\nd\ne");
  });

  it("is the whole text when nothing overlaps", () => {
    expect(appended("a\nb", "x\ny")).toBe("x\ny");
  });
});
