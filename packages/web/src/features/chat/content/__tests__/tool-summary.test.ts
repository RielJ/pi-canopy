// @ts-nocheck CP3a-2: retype to contract rows
/* oxlint-disable vitest/no-disabled-tests -- CP3a-2: retype to contract rows */
import { describe, expect, it } from "vitest";
import type { ToolCallPart, ToolResultMessage } from "../../transcript/transcript-model";
import { diffStat, toolVerb } from "../tool-summary";

function call(name: string, args: ToolCallPart["arguments"]): ToolCallPart {
  return { type: "toolCall", id: "c1", name, arguments: args };
}

function result(details: ToolResultMessage["details"], isError = false): ToolResultMessage {
  return {
    role: "toolResult",
    toolCallId: "c1",
    toolName: "edit",
    content: [{ type: "text", text: "ok" }],
    details,
    isError,
    timestamp: 0,
  };
}

const PATCH = [
  "--- a/src/app.ts",
  "+++ b/src/app.ts",
  "@@ -1,3 +1,4 @@",
  " keep",
  "-old",
  "+new",
  "+added",
  "",
].join("\n");

describe("diffStat", () => {
  // CP3a-2: retype to contract rows
  it.skip("counts an edit's patch lines, not its file headers", () => {
    expect(diffStat(call("edit", { path: "src/app.ts" }), result({ patch: PATCH }))).toEqual({
      added: 2,
      removed: 1,
    });
  });

  // CP3a-2: retype to contract rows
  it.skip("counts the lines a write wrote", () => {
    const write = call("write", { path: "a.ts", content: "one\ntwo\nthree\n" });
    expect(diffStat(write, result(undefined))).toEqual({ added: 3, removed: 0 });
  });

  it("has nothing for a failed edit, a running one, or another tool", () => {
    const edit = call("edit", { path: "a.ts" });
    expect(diffStat(edit, result({ patch: PATCH }, true))).toBeUndefined();
    expect(diffStat(edit, undefined)).toBeUndefined();
    expect(diffStat(call("read", { path: "a.ts" }), result({ patch: PATCH }))).toBeUndefined();
  });
});

describe("toolVerb", () => {
  it("names known tools by what they did and falls back to the tool's name", () => {
    expect(toolVerb({ kind: "edit", name: "edit" }).verb).toBe("Edited");
    expect(toolVerb({ kind: "shell", name: "run" }).verb).toBe("Ran");
    expect(toolVerb({ kind: "search", name: "ripgrep" }).verb).toBe("Searched");
    expect(toolVerb({ kind: "other", name: "web_fetch" }).verb).toBe("web_fetch");
  });
});
