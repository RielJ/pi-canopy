import { createModels, type MutableModels } from "@earendil-works/pi-ai";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { beforeEach, describe, expect, it } from "vitest";
import { createCappedModels } from "./capped-models";

// The real anthropic provider's static catalog: sync lookups need no credentials or network.
let inner: MutableModels;

beforeEach(() => {
  inner = createModels();
  inner.setProvider(anthropicProvider());
});

const config = {
  modelLimits: {
    "anthropic/claude-opus-4-6": { contextWindow: 200_000, maxTokens: 64_000 },
    "anthropic/claude-haiku-4-5": { contextWindow: 100_000 },
  },
};

describe("createCappedModels", () => {
  it("reports the overridden window and max tokens from getModel", () => {
    const original = inner.getModel("anthropic", "claude-opus-4-6");
    expect(original?.contextWindow).not.toBe(200_000);

    const models = createCappedModels({ models: inner, config });
    const capped = models.getModel("anthropic", "claude-opus-4-6");

    expect(capped).toMatchObject({
      id: "claude-opus-4-6",
      provider: "anthropic",
      contextWindow: 200_000,
      maxTokens: 64_000,
    });
    // The source catalog entry is not mutated.
    expect(inner.getModel("anthropic", "claude-opus-4-6")?.contextWindow).toBe(
      original?.contextWindow,
    );
  });

  it("keeps the catalog maxTokens when only the window is overridden", () => {
    const models = createCappedModels({ models: inner, config });
    const original = inner.getModel("anthropic", "claude-haiku-4-5");
    expect(models.getModel("anthropic", "claude-haiku-4-5")).toMatchObject({
      contextWindow: 100_000,
      maxTokens: original?.maxTokens,
    });
  });

  it("passes a model without an override through unchanged", () => {
    const models = createCappedModels({ models: inner, config });
    const plain = inner.getModel("anthropic", "claude-opus-4-5");
    expect(plain).toBeDefined();
    expect(models.getModel("anthropic", "claude-opus-4-5")).toBe(plain);
    expect(models.getModel("anthropic", "no-such-model")).toBeUndefined();
    expect(models.getModel("no-such-provider", "claude-opus-4-6")).toBeUndefined();
  });

  it("caps the same model in list and typed reads", async () => {
    const models = createCappedModels({ models: inner, config });
    const fromList = models.getModels("anthropic").find((m) => m.id === "claude-opus-4-6");
    const fromAll = models.getAllModels("anthropic").find((m) => m.id === "claude-opus-4-6");
    const typed = models.getModelOfType("chat", "anthropic", "claude-opus-4-6");
    const typedList = models
      .getModelsOfType("chat", "anthropic")
      .find((m) => m.id === "claude-opus-4-6");

    for (const model of [fromList, fromAll, typed, typedList]) {
      expect(model).toMatchObject({ contextWindow: 200_000 });
    }
    expect(models.getModels("anthropic")).toHaveLength(inner.getModels("anthropic").length);
    // No credentials are configured, so availability is empty; it still resolves through the wrapper.
    await expect(models.getAvailable("anthropic")).resolves.toEqual([]);
  });

  it("passes provider reads through", () => {
    const models = createCappedModels({ models: inner, config });
    expect(models.getProvider("anthropic")).toBe(inner.getProvider("anthropic"));
    expect(models.getProviders()).toEqual(inner.getProviders());
  });
});
