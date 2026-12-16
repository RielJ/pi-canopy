import { toolCall } from "@/mocks/row-builder";
import { describe, expect, it } from "vitest";
import { diffStat, toolVerb } from "../tool-summary";

describe("diffStat", () => {
  it("reads the lines the server counted for a finished edit", () => {
    const edit = toolCall({
      id: "c1",
      name: "edit",
      args: { path: "src/app.ts" },
      status: "done",
      diffStat: { added: 2, removed: 1 },
    });
    expect(diffStat(edit)).toEqual({ added: 2, removed: 1 });
  });

  it("reads the lines a finished write wrote", () => {
    const write = toolCall({
      id: "c2",
      name: "write",
      args: { path: "a.ts" },
      status: "done",
      diffStat: { added: 3, removed: 0 },
    });
    expect(diffStat(write)).toEqual({ added: 3, removed: 0 });
  });

  it("has nothing for a failed edit, a running one, or another tool", () => {
    const stat = { added: 2, removed: 1 };
    const edit = toolCall({ id: "c3", name: "edit", args: { path: "a.ts" }, diffStat: stat });
    expect(diffStat({ ...edit, status: "error" })).toBeUndefined();
    expect(diffStat({ ...edit, status: "running" })).toBeUndefined();
    expect(diffStat(toolCall({ id: "c4", name: "read", status: "done" }))).toBeUndefined();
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
