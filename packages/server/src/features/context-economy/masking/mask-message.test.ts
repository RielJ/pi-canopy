import type { AssistantMessage, ToolCall, ToolResultMessage } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import { DEFAULT_COMMAND_TOOLS } from "../command";
import { buildRecords, lightEntry, toolResultText } from "../vendor/condensed-milk/recall";
import { assistantMessage } from "../compaction/vcc-fixtures";
import {
  callLabel,
  isPlaceholder,
  maskAssistantArgs,
  maskResultMessage,
  resultId,
} from "./mask-message";

function result(text: string, timestamp = 1_000): ToolResultMessage {
  return {
    role: "toolResult",
    toolCallId: "call-1",
    toolName: "read",
    content: [{ type: "text", text }],
    isError: false,
    timestamp,
  };
}

function withCalls(calls: readonly ToolCall[], timestamp = 900): AssistantMessage {
  return { ...assistantMessage({ calls }), timestamp };
}

describe("callLabel", () => {
  it("uses the command line of a run call", () => {
    const call = { name: "run", arguments: { argv: ["pnpm", "test"] } };
    expect(callLabel({ call, commandTools: DEFAULT_COMMAND_TOOLS })).toBe("pnpm test");
  });

  it("uses the path of a read call", () => {
    const call = { name: "read", arguments: { path: "src/a.ts", offset: 4 } };
    expect(callLabel({ call, commandTools: DEFAULT_COMMAND_TOOLS })).toBe("src/a.ts");
  });

  it("falls back to the compact arguments", () => {
    const call = { name: "web_search", arguments: { query: "zod" } };
    expect(callLabel({ call, commandTools: DEFAULT_COMMAND_TOOLS })).toBe('{"query":"zod"}');
  });
});

describe("maskResultMessage", () => {
  const long = `first line of the file\n${"x".repeat(2_000)}\nlast`;

  it("replaces the text with a placeholder that names the size and the recall id", () => {
    const masked = maskResultMessage({ message: result(long), label: "src/a.ts" });
    const text = masked === undefined ? "" : toolResultText(masked);
    expect(text).toBe(
      `[cm-masked read #${resultId(result(long))}] src/a.ts (3 lines, 2.0KB; recall returns it)\nfirst line of the file`,
    );
    expect(isPlaceholder(text)).toBe(true);
  });

  it("keeps every other field", () => {
    const masked = maskResultMessage({ message: result(long), label: "src/a.ts" });
    expect({ ...masked, content: [] }).toEqual({ ...result(long), content: [] });
  });

  it("is deterministic", () => {
    const once = maskResultMessage({ message: result(long), label: "src/a.ts" });
    expect(maskResultMessage({ message: result(long), label: "src/a.ts" })).toEqual(once);
  });

  it("leaves a result its placeholder would not shorten", () => {
    expect(maskResultMessage({ message: result("ok"), label: "src/a.ts" })).toBeUndefined();
  });

  it("leaves a result with an image", () => {
    const message: ToolResultMessage = {
      ...result(long),
      content: [
        { type: "text", text: long },
        { type: "image", data: "AAAA", mimeType: "image/png" },
      ],
    };
    expect(maskResultMessage({ message, label: "shot" })).toBeUndefined();
  });

  it("names an id that recall finds among the stored originals", () => {
    const masked = maskResultMessage({ message: result(long), label: "src/a.ts" });
    const id = /#([0-9a-f]{10})\]/.exec(masked === undefined ? "" : toolResultText(masked))?.[1];
    const branch = [
      lightEntry({ id: "1", type: "message", message: withCalls([readCall]) }),
      lightEntry({ id: "2", type: "message", message: result(long) }),
    ];
    expect(buildRecords(branch, 10).records.map((r) => r.id)).toContain(id);
  });
});

const readCall: ToolCall = {
  type: "toolCall",
  id: "call-1",
  name: "read",
  arguments: { path: "src/a.ts" },
};

describe("maskAssistantArgs", () => {
  const writeCall: ToolCall = {
    type: "toolCall",
    id: "call-2",
    name: "write",
    arguments: { path: "src/b.ts", content: "line\n".repeat(200) },
  };

  it("replaces long write content and keeps the path", () => {
    const masked = maskAssistantArgs(withCalls([readCall, writeCall]));
    const blocks = masked?.message.content ?? [];
    expect(blocks[0]).toEqual(readCall);
    const args = blocks[1]?.type === "toolCall" ? blocks[1].arguments : {};
    expect(args["path"]).toBe("src/b.ts");
    expect(String(args["content"])).toMatch(/^\[cm-masked arg #[0-9a-f]{10}\] /);
    expect(masked?.savedChars).toBeGreaterThan(900);
  });

  it("names an args id that recall finds", () => {
    const message = withCalls([writeCall]);
    const masked = maskAssistantArgs(message);
    const block = masked?.message.content[0];
    const content = block?.type === "toolCall" ? String(block.arguments["content"]) : "";
    const id = /#([0-9a-f]{10})\]/.exec(content)?.[1];
    const branch = [lightEntry({ id: "1", type: "message", message })];
    expect(buildRecords(branch, 10).records.map((r) => r.id)).toContain(id);
  });

  it("returns undefined when no call has long arguments", () => {
    expect(maskAssistantArgs(withCalls([readCall]))).toBeUndefined();
  });
});
