import { askSentText } from "@pi-canopy/shared/canopy-tools/messaging";
import { finishedCall, toolCall } from "@/mocks/row-builder";
import type { ToolCallView } from "@pi-canopy/shared/transcript/transcript-parts";
import { describe, expect, it } from "vitest";
import { isNodeMessageTool, nodeMessageOf, userAskOf } from "../node-message";

type Args = ToolCallView["args"];

function call(name: string, args: Args): ToolCallView {
  return toolCall({ id: "c1", name, args });
}

/** `call` with the result the server joined to it. */
function answered(base: ToolCallView, text: string, isError = false): ToolCallView {
  return finishedCall(base, { text, isError });
}

describe("nodeMessageOf", () => {
  it("reads an ask, its target and the answer it got", () => {
    const ask = call("ask", { to: "Docs", kind: "code", question: "Where is the guide?" });
    expect(nodeMessageOf(ask)).toEqual({
      label: "Asking Docs",
      text: "Where is the guide?",
    });
    const done = answered(ask, '[Answer from "Docs" (thread:84a3)]\n\nUnder docs/guide.');
    expect(nodeMessageOf(done)).toEqual({
      label: "Asked Docs",
      text: "Where is the guide?",
      answer: "Under docs/guide.",
      answeredBy: { kind: "node", shortId: "84a3", title: "Docs", fromRecords: false },
    });
  });

  it("names who the question went to, not who it was addressed to (F236)", () => {
    const ask = call("ask", { to: "parent", kind: "brief", question: "Which one?" });
    const went = (to: string | null) =>
      nodeMessageOf(answered(ask, `${askSentText({ id: "ask-1", to })}End your turn now.`));
    expect(went(null)).toEqual({ label: "Asked you", text: "Which one?" });
    expect(went('Lead "A". Next')).toEqual({ label: 'Asked Lead "A". Next', text: "Which one?" });
  });

  it("reads who answered from the header of the result", () => {
    const ask = call("ask", { to: { ownerOf: "src/a.ts" }, kind: "code", question: "Why?" });
    const digest = "\n\n[Tree journal since your last turn]\n- Docs finished";
    const old = (text: string) => nodeMessageOf(answered(ask, text));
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

  it("names the parent, the user and a file's owner in words", () => {
    const to = (target: Args[string]) =>
      nodeMessageOf(answered(call("send", { to: target, text: "FYI" }), "Sent."))?.label;
    expect(to("parent")).toBe("Sent to the parent");
    expect(to("you")).toBe("Sent to you");
    expect(to({ ownerOf: "src/a.ts" })).toBe("Sent to the owner of src/a.ts");
  });

  it("reads a reply", () => {
    expect(
      nodeMessageOf(answered(call("reply", { askId: "t1:c9", answer: "Yes." }), "Delivered.")),
    ).toEqual({ label: "Replied", text: "Yes." });
  });

  it("leaves failed calls, bad arguments and other tools to the tool block", () => {
    const send = call("send", { to: "Docs", text: "hi" });
    expect(nodeMessageOf(answered(send, "No node named Docs", true))).toBeUndefined();
    expect(nodeMessageOf(call("send", { to: "Docs" }))).toBeUndefined();
    expect(nodeMessageOf(call("read", { path: "a" }))).toBeUndefined();
  });

  it("leaves an ask that went to the user to the question card", () => {
    const ask = call("ask", { to: "you", kind: "product", question: "Dark mode?" });
    // The server marks an ask routed to the user `waiting`.
    const routed: ToolCallView = { ...ask, status: "waiting" };
    expect(nodeMessageOf(routed)).toBeUndefined();
    expect(userAskOf(routed)).toEqual({ question: "Dark mode?" });
    expect(userAskOf(answered(ask, "ok"))).toBeUndefined();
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
