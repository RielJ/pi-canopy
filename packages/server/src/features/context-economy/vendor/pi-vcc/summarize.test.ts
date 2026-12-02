import type { Message } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import { RECALL_NOTE } from "./format";
import { compileRanked } from "./summarize";

const usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function assistant(content: Extract<Message, { role: "assistant" }>["content"]): Message {
  return {
    role: "assistant",
    content,
    api: "anthropic-messages",
    provider: "anthropic",
    model: "claude-test",
    usage,
    stopReason: "toolUse",
    timestamp: 0,
  };
}

const messages: Message[] = [
  { role: "user", content: "Fix the login redirect in src/auth/login.ts", timestamp: 0 },
  assistant([
    { type: "text", text: "Reading the login handler." },
    { type: "toolCall", id: "c1", name: "read", arguments: { path: "src/auth/login.ts" } },
  ]),
  {
    role: "toolResult",
    toolCallId: "c1",
    toolName: "read",
    content: [{ type: "text", text: "export function login() { redirect('/'); }" }],
    isError: false,
    timestamp: 0,
  },
  assistant([
    {
      type: "toolCall",
      id: "c2",
      name: "edit",
      arguments: { path: "src/auth/login.ts", oldText: "'/'", newText: "next" },
    },
  ]),
  {
    role: "toolResult",
    toolCallId: "c2",
    toolName: "edit",
    content: [{ type: "text", text: "ok" }],
    isError: false,
    timestamp: 0,
  },
];

describe("vendored pi-vcc compileRanked", () => {
  it("summarizes a transcript with the goal, the touched file, refs and the recall note", () => {
    const summary = compileRanked({ messages, sourceIndices: [10, 11, 12, 13, 14] });
    expect(summary).toContain("Fix the login redirect");
    expect(summary).toContain("src/auth/login.ts");
    expect(summary).toContain("(#11)");
    expect(summary.replace(/\s+/g, " ")).toContain(RECALL_NOTE);
  });

  it("is deterministic", () => {
    expect(compileRanked({ messages })).toBe(compileRanked({ messages }));
  });
});
