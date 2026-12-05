import { describe, expect, it } from "vitest";
import { BRIEF_CHANGE_MAX_CHARS, briefChange, briefUpdateMessage } from "./brief-change";

describe("briefUpdateMessage (node context rec #1)", () => {
  it("points to canopy_context and lists only the changed lines", () => {
    const before = "Goal: build the waiter.\nKeep the API.\nOwns src/waiter.";
    const after = "Goal: build the waiter.\nAdd a timeout.\nOwns src/waiter.";
    const message = briefUpdateMessage({ editor: "Root", before, after });
    expect(message).toBe(
      '[Brief updated by "Root"] Your brief in canopy_context changed; re-read it there before you continue.\n' +
        "What changed:\n- Keep the API.\n+ Add a timeout.",
    );
    expect(message).not.toContain("Goal: build the waiter.");
  });

  it("caps a large rewrite instead of repeating the brief", () => {
    const after = Array.from({ length: 200 }, (_, i) => `New line ${i}.`).join("\n");
    const change = briefChange("Old.", after);
    expect(change.length).toBe(BRIEF_CHANGE_MAX_CHARS);
    expect(change.endsWith("…")).toBe(true);
    expect(change.startsWith("- Old.\n+ New line 0.")).toBe(true);
  });

  it("sends only the pointer when nothing changed but whitespace lines", () => {
    expect(briefUpdateMessage({ editor: "Root", before: "A.", after: "A." })).not.toContain(
      "What changed",
    );
    expect(briefChange("", "A.")).toBe("+ A.");
  });
});
