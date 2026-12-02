import type { AssistantMessage, ToolCall, ToolResultMessage } from "@earendil-works/pi-ai";
import { ToolTask } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vitest";
import { assistantMessage } from "../compaction/vcc-fixtures";
import { RECALL_TOOL_NAME } from "../sections";
import { maskAssistantArgs, maskResultMessage, resultId } from "./mask-message";
import { createPlaceholderGuard, placeholderBlockReason } from "./placeholder-guard";

const longText = `${"const value = 1;\n".repeat(60)}end`;

/** The arguments of the first call of `calls`, after canopy's own masker replaced them. */
function maskedArguments(call: ToolCall): ToolCall["arguments"] {
  const message: AssistantMessage = { ...assistantMessage({ calls: [call] }), timestamp: 900 };
  const masked = maskAssistantArgs(message);
  const block = masked?.message.content[0];
  if (block?.type !== "toolCall") throw new Error("the call was not masked");
  return block.arguments;
}

function maskedResultText(): string {
  const message: ToolResultMessage = {
    role: "toolResult",
    toolCallId: "call-r",
    toolName: "grep",
    content: [{ type: "text", text: `first hit\n${"match\n".repeat(400)}` }],
    isError: false,
    timestamp: 1_000,
  };
  const masked = maskResultMessage({ message, label: "needle" });
  const block = masked?.content[0];
  if (block?.type !== "text") throw new Error("the result was not masked");
  expect(block.text).toContain(`#${resultId(message)}]`);
  return block.text;
}

describe("placeholderBlockReason", () => {
  it("blocks a write whose content is a masked-argument placeholder, naming recall and the id", () => {
    const original: ToolCall = {
      type: "toolCall",
      id: "call-w",
      name: "write",
      arguments: { path: "src/a.ts", content: longText },
    };
    const args = maskedArguments(original);
    const content = String(args["content"]);
    const id = /#([0-9a-f]{10})\]/.exec(content)?.[1];
    expect(id).toBeDefined();
    const reason = placeholderBlockReason({ name: "write", arguments: args });
    expect(reason).toContain("`content`");
    expect(reason).toContain(RECALL_TOOL_NAME);
    expect(reason).toContain(`#${id}`);
  });

  it("blocks a write whose content is a masked-result placeholder (two lines)", () => {
    const text = maskedResultText();
    expect(text.split("\n")).toHaveLength(2);
    const reason = placeholderBlockReason({
      name: "write",
      arguments: { path: "out.txt", content: text },
    });
    expect(reason).toContain(RECALL_TOOL_NAME);
    expect(reason).toMatch(/#[0-9a-f]{10}/);
  });

  it("blocks an edit whose oldText is an args placeholder", () => {
    const original: ToolCall = {
      type: "toolCall",
      id: "call-e",
      name: "edit",
      arguments: { path: "src/a.ts", oldText: longText, newText: `${longText}more` },
    };
    const args = maskedArguments(original);
    expect(String(args["oldText"])).toMatch(/^\[cm-masked arg /);
    const reason = placeholderBlockReason({ name: "edit", arguments: args });
    expect(reason).toContain("`oldText`");
  });

  it("blocks an edit whose edits[] entry is an args placeholder", () => {
    const original: ToolCall = {
      type: "toolCall",
      id: "call-m",
      name: "edit",
      arguments: { path: "src/a.ts", edits: [{ oldText: "short", newText: longText }] },
    };
    const args = maskedArguments(original);
    const reason = placeholderBlockReason({ name: "edit", arguments: args });
    expect(reason).toContain("`edits[0].newText`");
  });

  it("allows a normal write and a normal edit", () => {
    expect(
      placeholderBlockReason({
        name: "write",
        arguments: { path: "src/a.ts", content: longText },
      }),
    ).toBeUndefined();
    expect(
      placeholderBlockReason({
        name: "edit",
        arguments: { path: "src/a.ts", oldText: "const a = 1;", newText: "const a = 2;" },
      }),
    ).toBeUndefined();
  });

  it("allows a write that only mentions the prefix among other text", () => {
    const placeholder = String(
      maskedArguments({
        type: "toolCall",
        id: "call-w2",
        name: "write",
        arguments: { path: "x", content: longText },
      })["content"],
    );
    const doc = `# Masking\n\nA masked value looks like this:\n\n${placeholder}\n\nNever copy it.\n`;
    expect(
      placeholderBlockReason({ name: "write", arguments: { path: "docs/m.md", content: doc } }),
    ).toBeUndefined();
    expect(
      placeholderBlockReason({
        name: "write",
        arguments: { path: "docs/m.md", content: "the word cm-masked appears in prose" },
      }),
    ).toBeUndefined();
    expect(
      placeholderBlockReason({
        name: "bash",
        arguments: { command: `rg -n '[cm-masked ' ${placeholder}` },
      }),
    ).toBeUndefined();
  });

  it("never blocks the recall tool's own call", () => {
    expect(
      placeholderBlockReason({
        name: RECALL_TOOL_NAME,
        arguments: { id: "[cm-masked arg #0123456789] x" },
      }),
    ).toBeUndefined();
    expect(
      placeholderBlockReason({ name: RECALL_TOOL_NAME, arguments: { id: "#0123456789" } }),
    ).toBeUndefined();
  });
});

describe("createPlaceholderGuard", () => {
  const registration = createPlaceholderGuard();

  function beforeTool(call: { name: string; arguments: unknown }): unknown {
    const handler: unknown = Reflect.get(registration.handlers, "beforeTool");
    if (typeof handler !== "function") throw new Error("no beforeTool handler");
    return Reflect.apply(handler, undefined, [call, {}, {}]);
  }

  it("is a ToolTask hook", () => {
    expect(registration.task).toBe(ToolTask.definition.name);
  });

  it("returns { block } for a placeholder argument and undefined otherwise", async () => {
    const blocked = await beforeTool({
      name: "write",
      arguments: {
        path: "a",
        content: "[cm-masked arg #0123456789] a.ts (3 lines, 1KB; recall returns it)",
      },
    });
    expect(blocked).toEqual({ block: expect.stringContaining(RECALL_TOOL_NAME) });
    expect(await beforeTool({ name: "write", arguments: { path: "a", content: "ok" } })).toBe(
      undefined,
    );
  });
});
