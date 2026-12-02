import type { Message, Tool } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import { hiddenTools, withoutTools } from "./offered-tools";

const providers = new Map([
  ["fff_find", new Set(["global:fff"])],
  ["lint_file", new Set(["project:lint"])],
  // Two extensions register the same name; either one enables it.
  ["notes", new Set(["global:notes", "project:notes"])],
]);

describe("hiddenTools (tree-roles FR-T5, I23)", () => {
  it("hides the tools no enabled extension provides", () => {
    expect(hiddenTools(providers, new Set(["global:fff"]))).toEqual(["lint_file", "notes"]);
    expect(hiddenTools(providers, new Set(["project:notes"]))).toEqual(["fff_find", "lint_file"]);
    expect(hiddenTools(providers, new Set())).toEqual(["fff_find", "lint_file", "notes"]);
  });
});

const tool = (name: string): Tool => ({
  name,
  description: name,
  parameters: { type: "object", properties: {} },
});

describe("withoutTools: the hidden tools never reach the model, so the tool list never changes mid-run", () => {
  const baseline: Message = {
    role: "system",
    content: "base",
    sections: { canopy_context: "ctx" },
    toolsAdded: [tool("read"), tool("fff_find"), tool("lint_file")],
    timestamp: 1,
  };
  const user: Message = { role: "user", content: "hi", timestamp: 2 };

  it("drops hidden tools from the baseline, so the first request already lacks them", () => {
    const [first] = withoutTools([baseline, user], new Set(["fff_find"]));
    expect(first?.role === "system" ? first.toolsAdded?.map((t) => t.name) : undefined).toEqual([
      "read",
      "lint_file",
    ]);
  });

  it("drops a later patch whose only change was hiding those tools", () => {
    const patch: Message = {
      role: "system",
      content: "",
      toolsRemoved: [{ name: "fff_find" }],
      timestamp: 3,
    };
    const out = withoutTools([baseline, user, patch, user], new Set(["fff_find"]));
    expect(out.map((m) => m.role)).toEqual(["system", "user", "user"]);
  });

  it("keeps a patch's other changes and its section updates", () => {
    const patch: Message = {
      role: "system",
      content: "",
      sections: { canopy_context: "ctx2" },
      toolsRemoved: [{ name: "fff_find" }, { name: "lint_file" }],
      toolsAdded: [tool("write_summary")],
      timestamp: 3,
    };
    const [, , kept] = withoutTools([baseline, user, patch], new Set(["fff_find"]));
    expect(kept).toEqual({ ...patch, toolsRemoved: [{ name: "lint_file" }] });
  });

  it("returns the same array when nothing is hidden or nothing matches", () => {
    const messages = [baseline, user];
    expect(withoutTools(messages, new Set())).toBe(messages);
    expect(withoutTools(messages, new Set(["notes"]))).toBe(messages);
  });
});
