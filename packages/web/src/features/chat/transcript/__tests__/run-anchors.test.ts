import type { ToolCallView } from "@pi-canopy/shared/contract/transcript/transcript-parts";
import { describe, expect, it } from "vitest";
import { startedRun } from "../run-anchors";

function call(extra: Partial<ToolCallView> = {}): ToolCallView {
  return {
    type: "toolCall",
    id: "c1",
    name: "plan_multi",
    kind: "other",
    paths: [],
    argsSummary: "",
    args: {},
    status: "done",
    ...extra,
  };
}

describe("startedRun", () => {
  it("reads the background run id the call carries", () => {
    expect(startedRun(call({ backgroundRunId: "plan-1" }))).toBe("plan-1");
  });

  it("is undefined for a call that started no run", () => {
    expect(startedRun(call())).toBeUndefined();
  });
});
