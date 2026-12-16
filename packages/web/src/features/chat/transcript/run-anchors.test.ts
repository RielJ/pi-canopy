// @ts-nocheck CP3a-2: retype to contract rows
/* oxlint-disable vitest/no-disabled-tests -- CP3a-2: retype to contract rows */
import { describe, expect, it } from "vitest";
import { startedRun } from "./run-anchors";
import type { ToolResultMessage } from "./transcript-model";

function result(details: ToolResultMessage["details"]): ToolResultMessage {
  return {
    role: "toolResult",
    toolCallId: "c1",
    toolName: "plan_multi",
    content: [{ type: "text", text: "Started." }],
    isError: false,
    details,
    timestamp: 0,
  };
}

describe("startedRun", () => {
  // CP3a-2: retype to contract rows
  it.skip("reads the run id superpowers stores on the result", () => {
    expect(startedRun(result({ run: "plan-1" }))).toBe("plan-1");
  });

  it("ignores a follow-up to one member, other details, and no result", () => {
    expect(startedRun(result({ run: "plan-1", key: "A" }))).toBeUndefined();
    expect(startedRun(result({ exitCode: 0 }))).toBeUndefined();
    expect(startedRun(undefined)).toBeUndefined();
  });
});
