import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ThinkingLevel } from "@pi-canopy/host/protocol/messages";
import { afterEach, beforeEach, expect, it } from "vitest";
import { removeDir, tempDir } from "@/lib/git/testing/temp-repo";
import { listPiModels } from "../pi-model-list";
import { createPiModels } from "../pi-models";

let agentDir: string;

beforeEach(async () => {
  agentDir = await tempDir("pi-canopy-models-");
});
afterEach(() => removeDir(agentDir));

const list = async (env: NodeJS.ProcessEnv = {}) => {
  const result = await listPiModels({ models: createPiModels({ agentDir, env }), agentDir });
  if (!result.ok) throw new Error(result.error.reason);
  return result.value;
};
const savePiDefault = (defaultProvider: string, defaultModel: string) =>
  writeFile(join(agentDir, "settings.json"), JSON.stringify({ defaultProvider, defaultModel }));

it("lists only providers with credentials, with the thinking levels the host accepts", async () => {
  expect(await list()).toEqual({ models: [], defaultModel: null });
  const { models } = await list({ ANTHROPIC_API_KEY: "test" });
  expect(new Set(models.map((model) => model.provider))).toEqual(new Set(["anthropic"]));
  expect(models.every((model) => !model.shortName.startsWith("claude-"))).toBe(true);
  const levels = new Set(models.flatMap((model) => model.thinkingLevels));
  expect(levels.size).toBeGreaterThan(1);
  for (const level of levels) expect(ThinkingLevel.options).toContain(level);
});

it("takes the default from pi's settings when pi can use that model", async () => {
  const env = { ANTHROPIC_API_KEY: "test" };
  const [first] = (await list(env)).models;
  if (first === undefined) throw new Error("no model");
  await savePiDefault(first.provider, first.id);
  expect((await list(env)).defaultModel).toEqual({ provider: first.provider, id: first.id });
  await savePiDefault("openai", "gone");
  expect((await list(env)).defaultModel).toBeNull();
});

it("says why the models cannot be read", async () => {
  await mkdir(join(agentDir, "auth.json"));
  const result = await listPiModels({ models: createPiModels({ agentDir, env: {} }), agentDir });
  expect(result).toMatchObject({ ok: false, error: { kind: "unavailable" } });
});
