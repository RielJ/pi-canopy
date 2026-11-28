import type { AssistantMessage, JsonValue, ToolResultMessage } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import { needsYouMetaFrom } from "./needs-you-meta";

const USAGE: AssistantMessage["usage"] = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function assistant(text: string): { model: [AssistantMessage] } {
  return {
    model: [
      {
        role: "assistant",
        content: text === "" ? [] : [{ type: "text", text }],
        api: "anthropic-messages",
        provider: "anthropic",
        model: "m",
        usage: USAGE,
        stopReason: "stop",
        timestamp: 0,
      },
    ],
  };
}

function toolResult(toolName: string, details: JsonValue): { model: [ToolResultMessage] } {
  return {
    model: [
      {
        role: "toolResult",
        toolCallId: "c1",
        toolName,
        content: [{ type: "text", text: "ok" }],
        details,
        isError: false,
        timestamp: 0,
      },
    ],
  };
}

describe("needsYouMetaFrom", () => {
  it("returns the question of an ask that went to the user", () => {
    const details = { routedTo: "you", askId: "12:c1", question: "Which palette?\nmore" };
    expect(needsYouMetaFrom([toolResult("ask", details)], "ask_user")).toBe("Which palette?");
  });

  it("returns the newest ask_user question", () => {
    const entries = [
      assistant("ignored"),
      toolResult("read", {}),
      toolResult("ask_user", { question: "Postgres or SQLite?\nmore" }),
      toolResult("ask_user", { question: "older" }),
    ];
    expect(needsYouMetaFrom(entries, "ask_user")).toBe("Postgres or SQLite?");
  });

  it("returns the first line of the newest non-empty answer for turn_finished", () => {
    const entries = [
      assistant(""),
      assistant("\nDone: all tests pass.\nDetails"),
      assistant("old"),
    ];
    expect(needsYouMetaFrom(entries, "turn_finished")).toBe("Done: all tests pass.");
  });

  it("falls back to empty", () => {
    expect(needsYouMetaFrom([], "ask_user")).toBe("");
    expect(needsYouMetaFrom([toolResult("ask_user", { nope: 1 })], "ask_user")).toBe("");
    expect(needsYouMetaFrom([{ model: undefined }], "turn_finished")).toBe("");
  });
});
