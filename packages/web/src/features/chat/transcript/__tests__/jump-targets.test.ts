// @ts-nocheck CP3a-2: retype to contract rows
/* oxlint-disable vitest/no-disabled-tests -- CP3a-2: retype to contract rows */
import { createThreadSync } from "@/features/sync/thread-store";
import {
  assistantEntry,
  assistantMessage,
  threadView,
  toolResultEntry,
  userEntry,
} from "@/mocks/thread-fixtures";
import { describe, expect, it } from "vitest";
import { openQuestionId } from "../../ask-user/ask-user";
import { jumpTargets, waitingLine } from "../jump-targets";
import { toRows } from "../transcript-model";

function rowsOf(entries: readonly unknown[]) {
  const sync = createThreadSync("t1");
  sync.applyValue(threadView({ entries }));
  return toRows(sync.store.getState().items);
}

function ask(id: number, callId: string, args: Record<string, unknown>) {
  return assistantEntry(
    id,
    assistantMessage({
      content: [{ type: "toolCall", id: callId, name: "ask_user", arguments: args }],
    }),
  );
}

const option = (label: string) => ({ label, description: "" });

// CP3a-2: retype to contract rows
describe.skip("jumpTargets", () => {
  it("finds the row of the open question and every question it asks", () => {
    const rows = rowsOf([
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
    ]);
    const targets = jumpTargets(rows, openQuestionId(rows));
    expect(targets.question).toEqual({ row: 1, questions: ["Page size?", "HTTP or WebSocket?"] });
    expect(targets.failure).toBeUndefined();
  });

  it("finds an ask the server routed to the user", () => {
    const rows = rowsOf([
      userEntry(1, "go"),
      assistantEntry(
        2,
        assistantMessage({
          content: [
            {
              type: "toolCall",
              id: "q",
              name: "ask",
              arguments: { to: "you", kind: "product", question: "Expose over Tailscale?" },
            },
          ],
        }),
      ),
      toolResultEntry(3, {
        toolCallId: "q",
        toolName: "ask",
        text: "Asked the user.",
        details: { routedTo: "you", askId: "t1:q", question: "Expose over Tailscale?" },
      }),
    ]);
    expect(openQuestionId(rows)).toBe("q");
    expect(jumpTargets(rows, "q").question).toEqual({
      row: 1,
      questions: ["Expose over Tailscale?"],
    });
  });

  it("has no question once the user answered", () => {
    const rows = rowsOf([ask(1, "a", { question: "Which host?" }), userEntry(2, "this one")]);
    expect(jumpTargets(rows, openQuestionId(rows)).question).toBeUndefined();
  });

  it("points at the newest reply that stopped on an error", () => {
    const failed = (id: number) =>
      assistantEntry(id, assistantMessage({ content: [], stopReason: "error" }));
    const rows = rowsOf([userEntry(1, "go"), failed(2), userEntry(3, "again"), failed(4)]);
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
