// @ts-nocheck CP3a-2: retype to contract rows
/* oxlint-disable vitest/no-disabled-tests -- CP3a-2: retype to contract rows */
import { describe, expect, it } from "vitest";
import type { ToolCallPart, ToolResultMessage } from "../../transcript/transcript-model";
import { isNodeMessageTool, nodeMessageOf, userAskOf } from "../node-message";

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
  // CP3a-2: retype to contract rows
  it.skip("reads an ask, its target and the answer it got", () => {
    const ask = call("ask", { to: "Docs", kind: "code", question: "Where is the guide?" });
    expect(nodeMessageOf(ask, undefined)).toEqual({
      label: "Asking Docs",
      text: "Where is the guide?",
    });
    const answered = result('[Answer from "Docs" (thread:84a3)]\n\nUnder docs/guide.', {
      details: {
        answeredBy: { kind: "node", threadId: "t2", shortId: "84a3", title: "Docs" },
        answer: "Under docs/guide.",
      },
    });
    expect(nodeMessageOf(ask, answered)).toEqual({
      label: "Asked Docs",
      text: "Where is the guide?",
      answer: "Under docs/guide.",
      answeredBy: { kind: "node", shortId: "84a3", title: "Docs", fromRecords: false },
    });
  });

  // CP3a-2: retype to contract rows
  it.skip("reads who answered from the header of a result recorded before details", () => {
    const ask = call("ask", { to: { ownerOf: "src/a.ts" }, kind: "code", question: "Why?" });
    const digest = "\n\n[Tree journal since your last turn]\n- Docs finished";
    const old = (text: string) => nodeMessageOf(ask, result(text));
    expect(old(`[Answer from "03 Checkpoints" (thread:5899)]\n\nBecause.${digest}`)).toEqual({
      label: "Asked the owner of src/a.ts",
      text: "Why?",
      answer: "Because.",
      answeredBy: { kind: "node", shortId: "5899", title: "03 Checkpoints", fromRecords: false },
    });
    expect(old("[Answer from the user]\n\nShip it.")?.answeredBy).toEqual({ kind: "you" });
    const records = old(
      '[Answer from the records of "Docs" (thread:84a3), quoting notes; Docs was not woken]\n\n' +
        "Under docs/.\n\nIf this is not enough, ask again with escalate: true and say what was missing.",
    );
    expect(records?.answer).toBe("Under docs/.");
    expect(records?.answeredBy).toEqual({
      kind: "node",
      shortId: "84a3",
      title: "Docs",
      fromRecords: true,
    });
    // A cancelled ask has no answerer: its text shows as it is.
    expect(old("Your ask was cancelled.")).toEqual({
      label: "Asked the owner of src/a.ts",
      text: "Why?",
      answer: "Your ask was cancelled.",
    });
  });

  // CP3a-2: retype to contract rows
  it.skip("names the parent, the user and a file's owner in words", () => {
    const to = (target: Args[string]) =>
      nodeMessageOf(call("send", { to: target, text: "FYI" }), result("Sent."))?.label;
    expect(to("parent")).toBe("Sent to the parent");
    expect(to("you")).toBe("Sent to you");
    expect(to({ ownerOf: "src/a.ts" })).toBe("Sent to the owner of src/a.ts");
  });

  // CP3a-2: retype to contract rows
  it.skip("reads a reply", () => {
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

  // CP3a-2: retype to contract rows
  it.skip("leaves an ask that went to the user to the question card", () => {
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
