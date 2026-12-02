import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import { parseEntryRef, renderEntry, type StoredEntry } from "./recall-entry";

const usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function assistant(content: AssistantMessage["content"]): AssistantMessage {
  return {
    role: "assistant",
    content,
    api: "faux",
    provider: "faux",
    model: "faux",
    usage,
    stopReason: "toolUse",
    timestamp: 0,
  };
}

function entry(id: number, kind: string, message: Message): StoredEntry {
  return { id, kind, model: [message] };
}

function result(id: number, toolCallId: string, text: string): StoredEntry {
  return entry(id, "pi.toolResult", {
    role: "toolResult",
    toolCallId,
    toolName: "bash",
    content: [{ type: "text", text }],
    isError: false,
    timestamp: 0,
  });
}

describe("parseEntryRef", () => {
  it("reads #N and N; a 10-digit id is ambiguous with a result id", () => {
    expect(parseEntryRef("#42")).toEqual({ entryId: 42, ambiguous: false });
    expect(parseEntryRef(" 42 ")).toEqual({ entryId: 42, ambiguous: false });
    expect(parseEntryRef("1234567890")).toEqual({ entryId: 1_234_567_890, ambiguous: true });
  });

  it("is undefined for hex, shas, zero and empty ids", () => {
    for (const id of [undefined, "", "#", "#3f9a2c1d7e", "0", "#0", "1e5", "-4"])
      expect(parseEntryRef(id)).toBeUndefined();
  });
});

describe("renderEntry", () => {
  const call = assistant([
    { type: "text", text: "checking" },
    { type: "toolCall", id: "c1", name: "bash", arguments: { command: "ls" } },
    { type: "toolCall", id: "c2", name: "bash", arguments: { command: "pwd" } },
  ]);

  it("shows a call and the results of its tool calls, then stops", () => {
    const text = renderEntry({
      first: entry(10, "pi.assistant", call),
      following: [
        result(11, "c1", "a.ts"),
        result(12, "c2", "/repo"),
        result(13, "c9", "not ours"),
      ],
    });
    expect(text).toBe(
      [
        "assistant:",
        "checking",
        '→ bash {"command":"ls"}',
        '→ bash {"command":"pwd"}',
        "",
        "← bash:",
        "a.ts",
        "",
        "← bash:",
        "/repo",
      ].join("\n"),
    );
  });

  it("stops at the first entry that is not one of its results", () => {
    const text = renderEntry({
      first: entry(10, "pi.assistant", call),
      following: [
        entry(11, "pi.user", { role: "user", content: "stop", timestamp: 0 }),
        result(12, "c1", "late"),
      ],
    });
    expect(text).not.toContain("late");
  });

  it("shows a user message, and nothing for an entry with no message", () => {
    expect(
      renderEntry({
        first: entry(5, "pi.user", { role: "user", content: "fix the build", timestamp: 0 }),
        following: [],
      }),
    ).toBe("user:\nfix the build");
    expect(renderEntry({ first: { id: 6, kind: "pi.compaction" }, following: [] })).toBeUndefined();
  });
});
