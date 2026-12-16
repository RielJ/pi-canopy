import { assistantEntry, userEntry } from "@/mocks/thread-fixtures";
import { toolCall } from "@/mocks/row-builder";
import type { JsonObject } from "@pi-canopy/shared/contract/json";
import { describe, expect, it } from "vitest";
import { openQuestionId } from "../../ask-user/ask-user";
import { jumpTargets, waitingLine } from "../jump-targets";

function ask(seq: number, callId: string, args: JsonObject) {
  return assistantEntry(seq, {
    parts: [toolCall({ id: callId, name: "ask_user", args, status: "waiting" })],
  });
}

const option = (label: string) => ({ label, description: "" });

describe("jumpTargets", () => {
  it("finds the row of the open question and every question it asks", () => {
    const rows = [
      userEntry(1, "go"),
      ask(2, "a", {
        questions: [
          { question: "Page size?", header: "Size", options: [option("50"), option("100")] },
          {
            question: "HTTP or WebSocket?",
            header: "Wire",
            options: [option("HTTP"), option("WS")],
          },
        ],
      }),
    ];
    const targets = jumpTargets(rows, openQuestionId(rows));
    expect(targets.question).toEqual({ row: 1, questions: ["Page size?", "HTTP or WebSocket?"] });
    expect(targets.failure).toBeUndefined();
  });

  it("finds an ask the server routed to the user", () => {
    const rows = [
      userEntry(1, "go"),
      assistantEntry(2, {
        parts: [
          toolCall({
            id: "q",
            name: "ask",
            args: { to: "you", kind: "product", question: "Expose over Tailscale?" },
            status: "waiting",
          }),
        ],
      }),
    ];
    expect(openQuestionId(rows)).toBe("q");
    expect(jumpTargets(rows, "q").question).toEqual({
      row: 1,
      questions: ["Expose over Tailscale?"],
    });
  });

  it("has no question once the user answered", () => {
    const rows = [ask(1, "a", { question: "Which host?" }), userEntry(2, "this one")];
    expect(jumpTargets(rows, openQuestionId(rows)).question).toBeUndefined();
  });

  it("points at the newest reply that stopped on an error", () => {
    const failed = (seq: number) => assistantEntry(seq, { parts: [], end: "error" });
    const rows = [userEntry(1, "go"), failed(2), userEntry(3, "again"), failed(4)];
    expect(jumpTargets(rows, undefined).failure).toBe(3);
  });
});

describe("waitingLine", () => {
  it("quotes one question, and counts several", () => {
    expect(waitingLine({ row: 0, questions: ["Which host?"] })).toBe(
      "Waiting on your answer: Which host?",
    );
    expect(waitingLine({ row: 0, questions: ["Page size?", "HTTP or WebSocket?"] })).toBe(
      "Waiting on 2 answers: Page size? · HTTP or WebSocket?",
    );
  });
});
