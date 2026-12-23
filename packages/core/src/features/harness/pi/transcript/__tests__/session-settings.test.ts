import type { OrdinalEntry } from "@pi-canopy/host/protocol/session-entries";
import { describe, expect, it } from "vitest";
import { settingsFromEntries } from "../session-settings";

const entry = (
  id: string,
  parentId: string | null,
  fields: { readonly type: string } & Readonly<Record<string, unknown>>,
): OrdinalEntry => ({
  ordinal: Number(id),
  entry: { id, parentId, timestamp: "2026-12-23T00:00:00.000Z", ...fields },
});
const model = (modelId: string) => ({ type: "model_change", provider: "p", modelId });
const thinking = (thinkingLevel: string) => ({ type: "thinking_level_change", thinkingLevel });
const reply = (id: string) => ({
  type: "message",
  message: { role: "assistant", provider: "p", model: id, content: [] },
});

describe("settingsFromEntries", () => {
  it("takes the last model and level, from a change or a reply", () => {
    const entries = [
      entry("1", null, model("a")),
      entry("2", "1", thinking("high")),
      entry("3", "2", reply("b")),
    ];
    expect(settingsFromEntries(entries)).toEqual({
      model: { provider: "p", id: "b" },
      thinkingLevel: "high",
    });
    expect(settingsFromEntries([...entries, entry("4", "3", model("c"))]).model?.id).toBe("c");
  });

  it("ignores a branch the session left", () => {
    const entries = [
      entry("1", null, model("a")),
      entry("2", "1", model("left")),
      entry("3", "1", thinking("low")),
    ];
    expect(settingsFromEntries(entries)).toEqual({
      model: { provider: "p", id: "a" },
      thinkingLevel: "low",
    });
  });

  it("says nothing when the file does not", () => {
    expect(settingsFromEntries([])).toEqual({});
  });
});
