import { describe, expect, it } from "vitest";
import { mockScenarios, sampleData, withTaskScenario } from "../fixtures";

const SAMPLES = { feature: "sample", tasks: "sample" } as const;

describe("mockScenarios", () => {
  it("shows every sample by default (F45)", () => {
    expect(mockScenarios("")).toEqual(SAMPLES);
    expect(mockScenarios("?data=worst")).toEqual(SAMPLES);
  });

  it("turns each sample off on its own", () => {
    expect(mockScenarios("?feature=sample")).toEqual(SAMPLES);
    expect(mockScenarios("?feature=none")).toEqual({ ...SAMPLES, feature: "none" });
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
