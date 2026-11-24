import { createThreadSync } from "@/features/sync/thread-store";
import { assistantEntry, assistantMessage, threadView, userEntry } from "@/mocks/thread-fixtures";
import { describe, expect, it } from "vitest";
import { askedQuestion, openQuestionId } from "./ask-user";
import { toRows, type ToolCallPart, type ToolResultMessage } from "../transcript/transcript-model";

function rowsOf(entries: readonly unknown[]) {
  const sync = createThreadSync("t1");
  sync.applyValue(threadView({ entries }));
  return toRows(sync.store.getState().items);
}

function ask(id: number, callId: string) {
  return assistantEntry(
    id,
    assistantMessage({
      content: [{ type: "toolCall", id: callId, name: "ask_user", arguments: { question: "Q?" } }],
    }),
  );
}

describe("openQuestionId", () => {
  it("is the newest ask_user call with no user message after it", () => {
    expect(openQuestionId(rowsOf([userEntry(1, "go"), ask(2, "a"), ask(3, "b")]))).toBe("b");
  });

  it("is undefined once the user replied, or when nothing asked", () => {
    expect(openQuestionId(rowsOf([ask(1, "a"), userEntry(2, "yes")]))).toBeUndefined();
    expect(openQuestionId(rowsOf([userEntry(1, "go")]))).toBeUndefined();
  });
});

describe("askedQuestion", () => {
  const call = (args: ToolCallPart["arguments"]): ToolCallPart => ({
    type: "toolCall",
    id: "c1",
    name: "ask_user",
    arguments: args,
  });

  it("reads the call's arguments first, then the result's details", () => {
    expect(askedQuestion(call({ question: "  Which host?  " }), undefined)).toBe("Which host?");
    const result: ToolResultMessage = {
      role: "toolResult",
      toolCallId: "c1",
      toolName: "ask_user",
      content: [{ type: "text", text: "ok" }],
      details: { question: "From details?" },
      isError: false,
      timestamp: 0,
    };
    expect(askedQuestion(call({}), result)).toBe("From details?");
    expect(askedQuestion(call({ question: 3 }), undefined)).toBeUndefined();
  });
});
