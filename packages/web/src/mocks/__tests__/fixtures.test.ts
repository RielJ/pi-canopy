import { describe, expect, it } from "vitest";
import { mockScenarios, sampleData, withTaskScenario } from "../fixtures";

const SAMPLES = { improve: "sample", feature: "sample", tasks: "sample" } as const;

describe("mockScenarios", () => {
  it("shows every sample by default (F45)", () => {
    expect(mockScenarios("")).toEqual(SAMPLES);
    expect(mockScenarios("?data=worst")).toEqual(SAMPLES);
  });

  it("keeps the old sample switches and turns each sample off on its own", () => {
    expect(mockScenarios("?improve=sample&feature=sample")).toEqual(SAMPLES);
    expect(mockScenarios("?improve=empty")).toEqual({ ...SAMPLES, improve: "empty" });
    expect(mockScenarios("?improve=none&feature=none")).toEqual({
      ...SAMPLES,
      improve: "none",
      feature: "none",
    });
    expect(mockScenarios("?tasks=none")).toEqual({ ...SAMPLES, tasks: "none" });
  });

  it("?tasks=none leaves no tasks and no thread pointing at one", () => {
    const data = sampleData(0);
    expect(data.threads.some((t) => t.taskId !== undefined)).toBe(true);
    expect(withTaskScenario(data, "sample")).toBe(data);
    const none = withTaskScenario(data, "none");
    expect(none.tasks).toEqual([]);
    expect(none.threads.map((t) => t.id)).toEqual(data.threads.map((t) => t.id));
    expect(none.threads.some((t) => t.taskId !== undefined)).toBe(false);
  });
});
