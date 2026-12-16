import { describe, expect, it } from "vitest";
import { ModelsViewSchema } from "../models";

describe("ModelsViewSchema", () => {
  it("parses a model list with per-model thinking levels", () => {
    const view = ModelsViewSchema.parse({
      harness: "pi",
      models: [
        {
          provider: "anthropic",
          id: "claude-x",
          name: "Claude X",
          shortName: "X",
          thinkingLevels: ["off", "low", "high"],
        },
        { provider: "openai", id: "gpt", name: "GPT", shortName: "gpt", thinkingLevels: [] },
      ],
      defaultModel: null,
    });
    expect(view.models[0]?.thinkingLevels).toEqual(["off", "low", "high"]);
  });

  it("rejects a model without thinkingLevels", () => {
    expect(
      ModelsViewSchema.safeParse({
        harness: "pi",
        models: [{ provider: "a", id: "b", name: "c", shortName: "d" }],
        defaultModel: null,
      }).success,
    ).toBe(false);
  });
});
