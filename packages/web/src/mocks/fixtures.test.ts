import { describe, expect, it } from "vitest";
import { mockScenarios } from "./fixtures";

describe("mockScenarios", () => {
  it("shows both loop factory samples by default (F45)", () => {
    expect(mockScenarios("")).toEqual({ improve: "sample", feature: "sample" });
    expect(mockScenarios("?data=worst")).toEqual({ improve: "sample", feature: "sample" });
  });

  it("keeps the old sample switches and turns each sample off on its own", () => {
    expect(mockScenarios("?improve=sample&feature=sample")).toEqual({
      improve: "sample",
      feature: "sample",
    });
    expect(mockScenarios("?improve=empty")).toEqual({ improve: "empty", feature: "sample" });
    expect(mockScenarios("?improve=none&feature=none")).toEqual({
      improve: "none",
      feature: "none",
    });
  });
});
