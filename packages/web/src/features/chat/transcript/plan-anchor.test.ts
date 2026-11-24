import { describe, expect, it } from "vitest";
import { planIdFromHash, toolCallRow } from "./plan-anchor";
import type { TranscriptRow } from "./transcript-model";

function assistant(key: string, callIds: string[]): TranscriptRow {
  return {
    kind: "assistant",
    key,
    results: new Map(),
    message: {
      role: "assistant",
      content: callIds.map((id) => ({
        type: "toolCall",
        id,
        name: "propose_threads",
        arguments: {},
      })),
      api: "anthropic-messages",
      provider: "anthropic",
      model: "m",
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "toolUse",
      timestamp: 0,
    },
  };
}

describe("planIdFromHash", () => {
  it("reads the plan id with or without '#'", () => {
    expect(planIdFromHash("plan-abc")).toBe("abc");
    expect(planIdFromHash("#plan-abc")).toBe("abc");
    expect(planIdFromHash("other")).toBeUndefined();
    expect(planIdFromHash("")).toBeUndefined();
  });
});

describe("toolCallRow", () => {
  it("finds the row whose message holds the call", () => {
    const rows: TranscriptRow[] = [
      { kind: "gap", key: "gap-1" },
      assistant("a", ["c1"]),
      assistant("b", ["c2", "c3"]),
    ];
    expect(toolCallRow(rows, "c3")).toBe(2);
    expect(toolCallRow(rows, "missing")).toBe(-1);
  });
});
