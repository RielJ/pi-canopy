import { describe, expect, it } from "vitest";
import { hiddenTools } from "./offered-tools";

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
