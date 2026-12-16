import type { AssistantMessage } from "@earendil-works/pi-ai";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { INTERRUPTED_TOOL_TEXT, repairDanglingToolCalls } from "../repair";

const usage = {
  input: 1,
  output: 1,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 2,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

const assistant = (calls: string[]): AssistantMessage => ({
  role: "assistant",
  api: "anthropic-messages",
  provider: "anthropic",
  model: "m",
  usage,
  stopReason: calls.length > 0 ? "toolUse" : "stop",
  timestamp: 1,
  content: calls.map((id) => ({ type: "toolCall", id, name: "bash", arguments: {} })),
});

const result = (toolCallId: string) => ({
  role: "toolResult" as const,
  toolCallId,
  toolName: "bash",
  isError: false,
  timestamp: 1,
  content: [{ type: "text" as const, text: "ok" }],
});

const toolResults = (sm: SessionManager) =>
  sm
    .getBranch()
    .flatMap((entry) =>
      entry.type === "message" && entry.message.role === "toolResult"
        ? [{ id: entry.message.toolCallId, isError: entry.message.isError }]
        : [],
    );

describe("repairDanglingToolCalls", () => {
  it("closes the calls a killed host left open, after the results that did land", () => {
    const sm = SessionManager.inMemory("/w");
    sm.appendMessage({ role: "user", content: "go", timestamp: 1 });
    sm.appendMessage(assistant(["a", "b", "c"]));
    sm.appendMessage(result("a"));

    expect(repairDanglingToolCalls(sm, () => 9)).toBe(2);
    expect(toolResults(sm)).toEqual([
      { id: "a", isError: false },
      { id: "b", isError: true },
      { id: "c", isError: true },
    ]);
    const last = sm.getLeafEntry();
    expect(last?.type === "message" && last.message).toMatchObject({
      role: "toolResult",
      timestamp: 9,
      content: [{ type: "text", text: INTERRUPTED_TOOL_TEXT }],
    });
    // A second open finds nothing to close.
    expect(repairDanglingToolCalls(sm)).toBe(0);
  });

  it("leaves a finished turn alone, and a call answered before a later user message", () => {
    const finished = SessionManager.inMemory("/w");
    finished.appendMessage({ role: "user", content: "go", timestamp: 1 });
    finished.appendMessage(assistant([]));
    expect(repairDanglingToolCalls(finished)).toBe(0);

    // pi already sent "No result provided" for this one; a result now would land out of order.
    const later = SessionManager.inMemory("/w");
    later.appendMessage(assistant(["x"]));
    later.appendMessage({ role: "user", content: "continue", timestamp: 2 });
    expect(repairDanglingToolCalls(later)).toBe(0);
  });
});
