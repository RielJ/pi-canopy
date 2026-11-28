import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_COMPACTION_POLICY } from "@earendil-works/pi-durable";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { compactionPolicyFor, ConfigFileError, loadModelConfig } from "./model-config";
import { defaultModelsPaths, resolveAgentDir } from "./paths";

let dir: string;
let paths: { modelsJson: string; settingsJson: string; canopyConfigJson: string };

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "pi-canopy-config-"));
  paths = {
    modelsJson: join(dir, "models.json"),
    settingsJson: join(dir, "settings.json"),
    canopyConfigJson: join(dir, "config.json"),
  };
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const write = (file: string, value: unknown) =>
  writeFile(file, typeof value === "string" ? value : JSON.stringify(value));

describe("loadModelConfig", () => {
  it("returns empty overrides and Durable defaults when no file exists", async () => {
    const config = await loadModelConfig({ paths });
    expect(config).toEqual({ modelLimits: {}, compaction: {}, defaultModel: undefined });
    expect(compactionPolicyFor({ config, model: { provider: "a", id: "b" } })).toEqual(
      DEFAULT_COMPACTION_POLICY,
    );
  });

  it("merges pi CLI files first, then the pi-canopy config field by field", async () => {
    await write(paths.modelsJson, {
      providers: {
        anthropic: {
          modelOverrides: {
            "claude-opus-5": { contextWindow: 200_000, maxTokens: 64_000, name: "ignored" },
            "claude-sonnet-5-5": { contextWindow: 200_000 },
          },
        },
        zai: { apiKey: "secret", modelOverrides: { "glm-5.2": { contextWindow: 200_000 } } },
      },
    });
    await write(paths.settingsJson, {
      defaultProvider: "anthropic",
      defaultModel: "claude-opus-5",
      theme: "dark",
      compaction: {
        reserveTokens: 20_000,
        modelOverrides: { "anthropic/claude-opus-5-5": { keepRecentTokens: 30_000 } },
      },
    });
    await write(paths.canopyConfigJson, {
      otherFeature: { anything: true },
      modelOverrides: {
        "anthropic/claude-opus-5": { contextWindow: 150_000 },
        "openai-codex/gpt-6-sol": { maxTokens: 32_000 },
      },
      compaction: {
        keepRecentTokens: 25_000,
        modelOverrides: {
          "anthropic/claude-opus-5-5": { reserveTokens: 40_000 },
          "zai/glm-5.2": { enabled: false },
        },
      },
    });

    const config = await loadModelConfig({ paths });

    expect(config.modelLimits).toEqual({
      "anthropic/claude-opus-5": { contextWindow: 150_000, maxTokens: 64_000 },
      "anthropic/claude-sonnet-5-5": { contextWindow: 200_000 },
      "zai/glm-5.2": { contextWindow: 200_000 },
      "openai-codex/gpt-6-sol": { maxTokens: 32_000 },
    });
    expect(config.compaction).toEqual({
      reserveTokens: 20_000,
      keepRecentTokens: 25_000,
      modelOverrides: {
        "anthropic/claude-opus-5-5": { keepRecentTokens: 30_000, reserveTokens: 40_000 },
        "zai/glm-5.2": { enabled: false },
      },
    });
    expect(config.defaultModel).toEqual({ provider: "anthropic", id: "claude-opus-5" });

    expect(
      compactionPolicyFor({ config, model: { provider: "anthropic", id: "claude-opus-5-5" } }),
    ).toEqual({
      enabled: true,
      reserveTokens: 40_000,
      keepRecentTokens: 30_000,
      backgroundTokens: DEFAULT_COMPACTION_POLICY.backgroundTokens,
    });
    expect(
      compactionPolicyFor({ config, model: { provider: "anthropic", id: "claude-opus-5" } }),
    ).toMatchObject({ enabled: true, reserveTokens: 20_000, keepRecentTokens: 25_000 });
    expect(
      compactionPolicyFor({ config, model: { provider: "zai", id: "glm-5.2" } }),
    ).toMatchObject({ enabled: false });
  });

  it.each([
    ["modelsJson", "{ not json"],
    ["settingsJson", '{"compaction": '],
    ["canopyConfigJson", "[1, 2"],
  ] as const)("names %s when its JSON is malformed", async (which, text) => {
    await write(paths[which], text);
    const error = await loadModelConfig({ paths }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ConfigFileError);
    expect(error).toMatchObject({ kind: "invalid_json", path: paths[which] });
    expect(String(error)).toContain(paths[which]);
  });

  it("names the file and key path for a wrong shape, without echoing values", async () => {
    await write(paths.modelsJson, {
      providers: {
        zai: { apiKey: "sk-live-123", modelOverrides: { m: { contextWindow: "big" } } },
      },
    });
    const error = await loadModelConfig({ paths }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ConfigFileError);
    expect(error).toMatchObject({
      kind: "invalid_shape",
      path: paths.modelsJson,
      issues: ["providers.zai.modelOverrides.m.contextWindow"],
    });
    expect(String(error)).not.toContain("sk-live-123");
    expect(String(error)).not.toContain("big");
  });

  it("rejects negative compaction token counts", async () => {
    await write(paths.settingsJson, { compaction: { reserveTokens: -1 } });
    await expect(loadModelConfig({ paths })).rejects.toMatchObject({
      kind: "invalid_shape",
      path: paths.settingsJson,
      issues: ["compaction.reserveTokens"],
    });
  });

  it("reads maxConcurrentBuilds from the pi-canopy config and rejects zero", async () => {
    await write(paths.canopyConfigJson, { maxConcurrentBuilds: 3 });
    expect((await loadModelConfig({ paths })).maxConcurrentBuilds).toBe(3);
    await write(paths.canopyConfigJson, { maxConcurrentBuilds: 0 });
    await expect(loadModelConfig({ paths })).rejects.toMatchObject({
      kind: "invalid_shape",
      issues: ["maxConcurrentBuilds"],
    });
  });

  it("reads splitterModel as provider/modelId and rejects a bare id", async () => {
    await write(paths.canopyConfigJson, { splitterModel: "openrouter/anthropic/claude" });
    expect((await loadModelConfig({ paths })).splitterModel).toEqual({
      provider: "openrouter",
      id: "anthropic/claude",
    });
    await write(paths.canopyConfigJson, { splitterModel: "claude" });
    await expect(loadModelConfig({ paths })).rejects.toMatchObject({
      kind: "invalid_shape",
      issues: ["splitterModel"],
    });
  });

  it("reads roleModels per size and rejects a bare id (K9)", async () => {
    await write(paths.canopyConfigJson, {
      roleModels: { large: "anthropic/opus", small: "anthropic/haiku" },
    });
    expect((await loadModelConfig({ paths })).roleModels).toEqual({
      large: { provider: "anthropic", id: "opus" },
      small: { provider: "anthropic", id: "haiku" },
    });
    await write(paths.canopyConfigJson, { roleModels: { mid: "sonnet" } });
    await expect(loadModelConfig({ paths })).rejects.toMatchObject({ kind: "invalid_shape" });
  });

  it("rejects a pi-canopy override key that is not provider/modelId", async () => {
    await write(paths.canopyConfigJson, {
      modelOverrides: { "claude-opus-5": { contextWindow: 1 } },
    });
    await expect(loadModelConfig({ paths })).rejects.toMatchObject({
      kind: "invalid_shape",
      path: paths.canopyConfigJson,
    });
  });
});

describe("defaultModelsPaths", () => {
  it("uses ~/.pi/agent and ~/.config/pi-canopy under the given home", () => {
    expect(defaultModelsPaths({ home: "/h", env: {} })).toEqual({
      authJson: "/h/.pi/agent/auth.json",
      modelsJson: "/h/.pi/agent/models.json",
      settingsJson: "/h/.pi/agent/settings.json",
      canopyConfigJson: "/h/.config/pi-canopy/config.json",
    });
  });

  it("honours PI_CODING_AGENT_DIR like the pi CLI", () => {
    expect(resolveAgentDir({ home: "/h", env: { PI_CODING_AGENT_DIR: "~/agent" } })).toBe(
      "/h/agent",
    );
    expect(resolveAgentDir({ home: "/h", env: { PI_CODING_AGENT_DIR: "/x/y" } })).toBe("/x/y");
  });
});
