import { describe, expect, it } from "vitest";
import { TranscriptBuilder } from "./vcc-fixtures";
import { headMarkerSummary, vccInput } from "./vcc-input";

const WRAPPED = (summary: string) =>
  `The conversation history before this point was compacted into the following summary:\n\n<summary>\n${summary}\n</summary>`;

describe("vccInput", () => {
  it("numbers every message with its entry id", () => {
    const t = new TranscriptBuilder(500);
    t.user("Fix the flaky test");
    t.call({ name: "read", args: { path: "a.ts" }, result: "x" });
    const input = vccInput(t.entries);
    expect(input.sourceIndices).toEqual([500, 501, 502]);
    expect(input.messages.map((m) => m.role)).toEqual(["user", "assistant", "toolResult"]);
    expect(input.previousSummary).toBeUndefined();
  });

  it("takes the earlier summary from a leading head marker, unwrapped", () => {
    const t = new TranscriptBuilder();
    t.add("pi.compaction", [
      { role: "user", content: [{ type: "text", text: WRAPPED("## Goal\nold") }], timestamp: 0 },
    ]);
    t.user("next step");
    const input = vccInput(t.entries);
    expect(input.previousSummary).toBe("## Goal\nold");
    expect(input.messages).toHaveLength(1);
    expect(input.sourceIndices).toEqual([101]);
  });

  it("marks pi-canopy's injected user entries but not the feature brief", () => {
    const t = new TranscriptBuilder();
    t.user("Build the thing", "canopy.feature_brief");
    t.user("Message from the parent", "canopy.node_message");
    t.user("typed by the user");
    const injected = vccInput(t.entries).messages.map((m) => "injected" in m);
    expect(injected).toEqual([false, true, false]);
  });

  it("skips mid-conversation system messages", () => {
    const t = new TranscriptBuilder();
    t.add("pi.system", [{ role: "system", content: "sections", timestamp: 0 }]);
    t.user("hi");
    expect(vccInput(t.entries).sourceIndices).toEqual([101]);
  });

  it("reads no summary from an entry that is not a head marker", () => {
    expect(headMarkerSummary({ id: 1, kind: "pi.user" })).toBeUndefined();
  });
});
