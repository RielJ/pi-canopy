import { describe, expect, it } from "vitest";
import { autoStartRequestId } from "@/features/threads/lifecycle/auto-start";
import {
  COMPLETION_PROMPT,
  DRIVER_COMPLETION_PROMPT,
  synthesisRequestId,
} from "@/features/threads/lifecycle/lifecycle";
import { type TurnStart, classifyTurn } from "./classify-turn";

const node: TurnStart = {
  requestId: "6bcea4ef-555a-453f-b7ed-205bc86720ba",
  text: "Please also cover the empty state.",
  head: false,
  mode: "build",
  first: false,
};

function kindOf(change: Partial<TurnStart>): string {
  return classifyTurn({ ...node, ...change }).kind;
}

describe("classifyTurn", () => {
  it("reads each server-sent request id", () => {
    expect(kindOf({ requestId: "canopy-split:r1" })).toBe("brief");
    expect(kindOf({ requestId: "canopy-brief:q1" })).toBe("brief");
    expect(kindOf({ requestId: autoStartRequestId("12") })).toBe("build");
    expect(kindOf({ requestId: "plan:p1:k1" })).toBe("build");
    expect(kindOf({ requestId: "launch_plan:p1" })).toBe("build");
    expect(kindOf({ requestId: "auto-complete:autostart:12" })).toBe("completion");
    expect(kindOf({ requestId: "roll-up:40:1795574536498" })).toBe("roll_up");
    expect(kindOf({ requestId: "tree-done:41:first", head: true })).toBe("head_wake");
    expect(kindOf({ requestId: "driver-wake:7:120", head: true })).toBe("head_wake");
    expect(kindOf({ requestId: "child-question:41:call_1" })).toBe("question");
    expect(kindOf({ requestId: "parent-answer:41:call_1" })).toBe("answer");
    expect(kindOf({ requestId: "node-send:s/41/call_4" })).toBe("message");
    expect(kindOf({ requestId: "verdict:41:call_2" })).toBe("reopen");
    expect(kindOf({ requestId: "rebase:42:1" })).toBe("rebase");
    expect(kindOf({ requestId: "brief-update:42:call_3" })).toBe("nudge");
  });

  it("splits a synthesis into the HEAD's fork settle and a sub-head's judging", () => {
    const requestId = synthesisRequestId("g1", 2);
    expect(kindOf({ requestId, head: true, mode: "discuss" })).toBe("fork_settle");
    expect(kindOf({ requestId, head: false, mode: "discuss" })).toBe("judge");
  });

  it("counts a completion under your own request id as a Done click", () => {
    expect(classifyTurn({ ...node, text: COMPLETION_PROMPT })).toEqual({
      kind: "completion",
      doneClick: true,
    });
    expect(classifyTurn({ ...node, text: DRIVER_COMPLETION_PROMPT }).doneClick).toBe(true);
    const auto = classifyTurn({
      ...node,
      requestId: "auto-complete:autostart:12",
      text: COMPLETION_PROMPT,
    });
    expect(auto).toEqual({ kind: "completion", doneClick: false });
  });

  it("takes a build node's first turn under your own request id as its build", () => {
    expect(kindOf({ first: true })).toBe("build");
    expect(kindOf({ first: true, mode: "discuss" })).toBe("user");
    expect(kindOf({ first: true, head: true })).toBe("user");
  });

  it("falls back to user for your messages, retries and turns without a request id", () => {
    expect(kindOf({})).toBe("user");
    expect(kindOf({ requestId: undefined, text: undefined })).toBe("user");
  });
});
