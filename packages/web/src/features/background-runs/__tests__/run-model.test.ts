import type {
  BackgroundMemberView,
  BackgroundRunView,
} from "@pi-canopy/shared/background-runs/background-run";
import { describe, expect, it } from "vitest";
import { memberElapsed, runCost, runProgress, runSummary, shortModel } from "../run-model";

function member(status: BackgroundMemberView["status"], cost = 0.1): BackgroundMemberView {
  return {
    key: status,
    label: status,
    model: "m",
    status,
    followups: 0,
    tokens: 0,
    cost,
    startedAt: 1_000,
    updatedAt: 4_000,
    hasOutput: false,
    hasPrompt: true,
  };
}

const run = (members: BackgroundMemberView[]): BackgroundRunView => ({
  runId: "r",
  kind: "review",
  task: "t",
  createdAt: 0,
  members,
});

describe("run model", () => {
  it("summarises members without the zero counts", () => {
    expect(runSummary(run([]))).toBe("no members yet");
    expect(runSummary(run([member("done"), member("error"), member("running")]))).toBe(
      "1 done · 1 running · 1 failed",
    );
  });

  it("drops the provider from a model id", () => {
    expect(shortModel("anthropic/claude-opus-5-5")).toBe("claude-opus-5-5");
    expect(shortModel("glm-5.2")).toBe("glm-5.2");
  });

  it("counts failed members as finished", () => {
    expect(runProgress(run([member("done"), member("error"), member("running")]))).toBe("2/3");
  });

  it("sums cost and stops a finished member's clock at its last entry", () => {
    expect(runCost(run([member("done", 0.25), member("running", 0.5)]))).toBe(0.75);
    expect(memberElapsed(member("done"), 10_000)).toBe(3_000);
    expect(memberElapsed(member("running"), 10_000)).toBe(9_000);
  });
});
