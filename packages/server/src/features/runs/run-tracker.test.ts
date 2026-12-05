import { OUTSIDE_READ_REQUEST_KIND } from "@pi-canopy/shared/api/endpoints";
import {
  NODE_MESSAGE_ENTRY_KIND,
  SYNTHESIS_ENTRY_KIND,
} from "@pi-canopy/shared/threads/transcript-entries";
import type { JsonValue } from "@earendil-works/chord/json";
import { AssistantEntry, type EntryRecord, ToolResultEntry } from "@earendil-works/pi-durable";
import { assistantMessage } from "@/features/context-economy/compaction/vcc-fixtures";
import { describe, expect, it } from "vitest";
import {
  completingFrom,
  completionFailuresFrom,
  NO_TURN,
  needsYouAfter,
  type TurnTrack,
  turnAfter,
} from "./run-tracker";

describe("completingFrom (canopy.completions)", () => {
  it("lists the threads with an active completion turn", () => {
    expect([...completingFrom({ active: { "4": "req-1", "9": "req-2" } })]).toEqual(["4", "9"]);
  });

  it("is empty for a missing or malformed value", () => {
    expect(completingFrom(undefined).size).toBe(0);
    expect(completingFrom({ active: { "4": 1 } }).size).toBe(0);
  });
});

describe("completionFailuresFrom (canopy.completions, §12.3)", () => {
  it("maps each failed completion turn to its error", () => {
    const value = { active: {}, failed: { "4": { requestId: "req-1", error: "no summary" } } };
    expect([...completionFailuresFrom(value)]).toEqual([["4", "no summary"]]);
  });

  it("reads a document written before `failed` existed, and ignores malformed values", () => {
    expect(completionFailuresFrom({ active: { "4": "req-1" } }).size).toBe(0);
    expect(completionFailuresFrom(undefined).size).toBe(0);
  });
});

describe("needsYouAfter (§12.3)", () => {
  const input = (kind: string) => ({
    kind,
    model: [{ role: "user" as const, content: "next", timestamp: 1 }],
  });

  it("clears on any placed input, the synthesis entry included", () => {
    expect(needsYouAfter("ask_user", input("pi.user"), "ask_user")).toBeNull();
    expect(needsYouAfter("turn_finished", input(SYNTHESIS_ENTRY_KIND), "text")).toBeNull();
  });

  it("keeps it on another node's passive message, and clears it on one that starts a turn", () => {
    const message = (passive: boolean) => ({
      ...input(NODE_MESSAGE_ENTRY_KIND),
      data: { fromThreadId: "7", title: "Docs", summary: "moved", ...(passive ? { passive } : {}) },
    });
    expect(needsYouAfter("ask_user", message(true), "ask_user")).toBe("ask_user");
    expect(needsYouAfter("ask_user", message(false), "ask_user")).toBeNull();
  });

  const toolResult = (toolName: string, details: JsonValue, isError = false) => ({
    kind: ToolResultEntry.kind,
    model: [
      {
        role: "toolResult" as const,
        toolCallId: "call-1",
        toolName,
        content: [],
        details,
        isError,
        timestamp: 1,
      },
    ],
  });

  it("sets ask_user for an ask that went to the user, not for one that parked on a node", () => {
    const toUser = { routedTo: "you", askId: "12:call-1", question: "Which palette?" };
    expect(needsYouAfter(null, toolResult("ask", toUser), "text")).toBe("ask_user");
    expect(needsYouAfter(null, toolResult("ask", { answered: true }), "text")).toBeNull();
  });

  it("sets ask_user for an outside-read request, whichever tool asked", () => {
    const details = { kind: OUTSIDE_READ_REQUEST_KIND, path: "~/x/a.ts", dir: "/h/x" };
    expect(needsYouAfter(null, toolResult("read", details), "ask_user")).toBe("ask_user");
    expect(needsYouAfter(null, toolResult("run", details), "text")).toBe("ask_user");
  });

  it("sets ask_user for both tool names, but not for a refused call", () => {
    const asked = { question: "Which branch?" };
    expect(needsYouAfter(null, toolResult("ask_user", asked), "text")).toBe("ask_user");
    expect(needsYouAfter(null, toolResult("ask_user_question", asked), "ask_user")).toBe(
      "ask_user",
    );
    const refused = toolResult("ask_user_question", null, true);
    expect(needsYouAfter(null, refused, "ask_user")).toBeNull();
  });

  it("keeps the state for other tool results", () => {
    expect(needsYouAfter(null, toolResult("read", { truncated: false }), "ask_user")).toBeNull();
  });
});

describe("turnAfter: who started the newest turn", () => {
  type Entry = Pick<EntryRecord, "kind" | "model" | "data">;
  const user = (passive = false): Entry => ({
    kind: passive ? NODE_MESSAGE_ENTRY_KIND : "pi.user",
    model: [{ role: "user", content: "next", timestamp: 1 }],
    data: passive ? { fromThreadId: "7", title: "Docs", summary: "moved", passive } : null,
  });
  const answer: Entry = {
    kind: AssistantEntry.kind,
    model: [assistantMessage({ text: "done" })],
    data: null,
  };
  const fold = (steps: [Entry, "you" | "node" | undefined][]) =>
    steps.reduce<TurnTrack>((turn, [entry, by]) => turnAfter(turn, entry, by), NO_TURN);

  it("is the starter of a fresh turn's input, and a missing request id counts as yours", () => {
    expect(fold([[user(), "node"]]).by).toBe("node");
    expect(fold([[user(), "you"]]).by).toBe("you");
    expect(fold([[user(), undefined]]).by).toBe("you");
  });

  it("a new turn after an answer takes its own starter", () => {
    expect(
      fold([
        [user(), "you"],
        [answer, undefined],
        [user(), "node"],
        [answer, undefined],
      ]).by,
    ).toBe("node");
    expect(
      fold([
        [user(), "node"],
        [answer, undefined],
        [user(), "you"],
      ]).by,
    ).toBe("you");
  });

  it("you steering into a node's open turn makes it yours, and a node steering into yours keeps it", () => {
    expect(
      fold([
        [user(), "node"],
        [user(), "you"],
        [answer, undefined],
      ]).by,
    ).toBe("you");
    expect(
      fold([
        [user(), "you"],
        [user(), "node"],
        [answer, undefined],
      ]).by,
    ).toBe("you");
  });

  it("a passive message starts no turn", () => {
    expect(
      fold([
        [user(), "node"],
        [answer, undefined],
        [user(true), "you"],
      ]).by,
    ).toBe("node");
  });
});
