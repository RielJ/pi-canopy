import type {
  AssistantRow,
  TranscriptRow,
  UserRow,
} from "@pi-canopy/shared/contract/transcript/transcript-rows";
import type { ToolCallView } from "@pi-canopy/shared/contract/transcript/transcript-parts";
import { describe, expect, it } from "vitest";
import {
  assistantText,
  formatCount,
  formatTokens,
  hasOutline,
  headingsOf,
  inheritedTokens,
  outlineOf,
  toolResultText,
  userImages,
  userText,
} from "../transcript-model";

let seq = 0;

function user(key: string, text: string): UserRow {
  seq += 1;
  return {
    key,
    seq,
    kind: "user",
    at: seq,
    parts: [{ type: "text", markdown: text }],
    forkable: true,
  };
}

function reply(
  key: string,
  parts: AssistantRow["parts"],
  extra: Partial<Pick<AssistantRow, "end" | "error" | "usage">> = {},
): AssistantRow {
  seq += 1;
  return {
    key,
    seq,
    kind: "assistant",
    at: seq,
    parts,
    end: "done",
    turnEnd: false,
    forkable: true,
    ...extra,
  };
}

function call(name: string, extra: Partial<ToolCallView> = {}): ToolCallView {
  return {
    type: "toolCall",
    id: `call-${name}`,
    name,
    kind: "other",
    paths: [],
    argsSummary: "",
    args: {},
    status: "done",
    ...extra,
  };
}

describe("part readers", () => {
  it("reads text and images from user and assistant parts", () => {
    const row = user("u1", "hello");
    expect(userText(row.parts)).toBe("hello");
    expect(userImages([{ type: "image", mimeType: "image/png", data: "AA==" }])).toHaveLength(1);
    expect(
      assistantText([
        { type: "thinking", text: "hm", redacted: false },
        { type: "text", markdown: "a" },
        { type: "text", markdown: "b" },
      ]),
    ).toBe("a\n\nb");
  });

  it("reads a finished call's result text", () => {
    expect(toolResultText(call("read", { result: { text: "file body", images: [] } }))).toBe(
      "file body",
    );
    expect(toolResultText(call("read", { status: "error", error: "no such file" }))).toBe(
      "no such file",
    );
    expect(toolResultText(call("read", { status: "running" }))).toBe("");
  });
});

describe("formatting", () => {
  it("groups token counts", () => {
    expect(formatCount(1234567)).toBe("1,234,567");
  });

  it("abbreviates token counts for the usage footer", () => {
    expect([0, 412, 1000, 1840, 9950, 128_000, 999_500].map(formatTokens)).toEqual([
      "0",
      "412",
      "1k",
      "1.8k",
      "10k",
      "128k",
      "1M",
    ]);
    expect([1_250_000, 12_000_000].map(formatTokens)).toEqual(["1.3M", "12M"]);
  });
});

describe("headingsOf", () => {
  it("skips a # line inside a fenced code block", () => {
    const text = "# Real\n\n```sh\n# a shell comment\n```\n";
    expect(headingsOf([text]).map((heading) => heading.text)).toEqual(["Real"]);
  });

  it("numbers headings across text parts in render order", () => {
    const headings = headingsOf(["# One\n\n> ## Quoted", "# Two"]);
    expect(headings.map(({ text, index }) => [text, index])).toEqual([
      ["One", 0],
      ["Quoted", 1],
      ["Two", 2],
    ]);
  });
});

describe("outlineOf", () => {
  it("lists user messages and final replies, not the tool-call steps between", () => {
    const rows: TranscriptRow[] = [
      user("u1", "Fix the login bug"),
      reply("a1", [{ type: "text", markdown: "Looking" }, call("read")]),
      reply("a2", [{ type: "text", markdown: "# Fixed\n\nDone." }]),
    ];
    expect(hasOutline(rows)).toBe(true);
    expect(outlineOf(rows).map(({ key, row, role, label }) => [key, row, role, label])).toEqual([
      ["u1", 0, "user", "Fix the login bug"],
      ["a2", 2, "assistant", "Fixed"],
    ]);
  });

  it("keeps a failed reply that ends on a tool call", () => {
    const rows: TranscriptRow[] = [reply("a1", [call("read")], { end: "error", error: "boom" })];
    expect(outlineOf(rows).map((entry) => entry.key)).toEqual(["a1"]);
  });

  it("lists nothing for a build turn of tool calls only", () => {
    expect(hasOutline([reply("a1", [call("read")])])).toBe(false);
  });
});

describe("inheritedTokens", () => {
  const usage = { model: "m", input: 100, output: 20, cacheRead: 5, cacheWrite: null };
  const rows: TranscriptRow[] = [
    user("u1", "q"),
    reply("a1", [{ type: "text", markdown: "x" }], { usage }),
    user("u2", "q2"),
    reply("a2", [{ type: "text", markdown: "y" }], { usage: { ...usage, input: 300 } }),
  ];

  it("counts the context of the latest reply before the anchor", () => {
    expect(inheritedTokens(rows, "u2")).toBe(125);
    expect(inheritedTokens(rows, undefined)).toBe(325);
  });

  it("is undefined before any reply or for an anchor not loaded", () => {
    expect(inheritedTokens(rows, "u1")).toBeUndefined();
    expect(inheritedTokens(rows, "missing")).toBeUndefined();
  });
});
