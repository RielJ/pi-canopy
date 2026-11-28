import { describe, expect, it } from "vitest";
import type { ToolCallPart, ToolResultMessage } from "../transcript/transcript-model";
import { isNodeMessageTool, nodeMessageOf, userAskOf } from "./node-message";

type Args = ToolCallPart["arguments"];

function call(name: string, args: Args): ToolCallPart {
  return { type: "toolCall", id: "c1", name, arguments: args };
}

function result(text: string, extra: Partial<ToolResultMessage> = {}): ToolResultMessage {
  return {
    role: "toolResult",
    toolCallId: "c1",
    toolName: "ask",
    content: [{ type: "text", text }],
    details: undefined,
    isError: false,
    timestamp: 0,
    ...extra,
  };
}

describe("nodeMessageOf", () => {
  it("reads an ask, its target and the answer it got", () => {
    const ask = call("ask", { to: "Docs", kind: "code", question: "Where is the guide?" });
    expect(nodeMessageOf(ask, undefined)).toEqual({
      label: "Asking Docs",
      text: "Where is the guide?",
    });
    expect(nodeMessageOf(ask, result('[Answer from "Docs"]\n\nUnder docs/guide.'))).toEqual({
      label: "Asked Docs",
      text: "Where is the guide?",
      answer: '[Answer from "Docs"]\n\nUnder docs/guide.',
    });
  });

  it("names the parent, the user and a file's owner in words", () => {
    const to = (target: Args[string]) =>
      nodeMessageOf(call("send", { to: target, text: "FYI" }), result("Sent."))?.label;
    expect(to("parent")).toBe("Sent to the parent");
    expect(to("you")).toBe("Sent to you");
    expect(to({ ownerOf: "src/a.ts" })).toBe("Sent to the owner of src/a.ts");
  });

  it("reads a reply", () => {
    expect(
      nodeMessageOf(call("reply", { askId: "t1:c9", answer: "Yes." }), result("Delivered.")),
    ).toEqual({ label: "Replied", text: "Yes." });
  });

  it("leaves failed calls, bad arguments and other tools to the tool block", () => {
    const send = call("send", { to: "Docs", text: "hi" });
    expect(nodeMessageOf(send, result("No node named Docs", { isError: true }))).toBeUndefined();
    expect(nodeMessageOf(call("send", { to: "Docs" }), undefined)).toBeUndefined();
    expect(nodeMessageOf(call("read", { path: "a" }), undefined)).toBeUndefined();
  });

  it("leaves an ask that went to the user to the question card", () => {
    const ask = call("ask", { to: "you", kind: "product", question: "Dark mode?" });
    const routed = result("Asked the user.", {
      details: { routedTo: "you", askId: "t1:c1", question: "Dark mode?" },
    });
    expect(nodeMessageOf(ask, routed)).toBeUndefined();
    expect(userAskOf(ask, routed)).toEqual({ question: "Dark mode?" });
    expect(userAskOf(ask, result("ok"))).toBeUndefined();
  });

  it("knows the messaging tools", () => {
    expect(["ask", "send", "reply", "read"].map(isNodeMessageTool)).toEqual([
      true,
      true,
      true,
      false,
    ]);
  });
});
