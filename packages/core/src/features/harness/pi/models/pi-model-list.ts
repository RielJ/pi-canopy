/**
 * The models pi can use now, for the model pickers: pi-ai's chat models whose provider has
 * credentials. The default is the one in pi's own settings file.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type Api,
  getSupportedThinkingLevels,
  type Model,
  type Models,
} from "@earendil-works/pi-ai";
import type { ModelOption } from "@pi-canopy/shared/settings/models";
import type { ModelRef } from "@pi-canopy/shared/threads/thread-requests";
import { z } from "zod";
import type { HarnessModels, StartFailure } from "../../port/harness";
import { err, ok, type Result } from "../../port/result";
import { authJsonPath } from "./pi-models";

const PiSettingsSchema = z.object({ defaultProvider: z.string(), defaultModel: z.string() });

/** `claude-opus-5-5` → `opus-5-5`; other ids unchanged. */
const shortNameOf = (id: string): string =>
  id.startsWith("claude-") ? id.slice("claude-".length) : id;

function toOption(model: Model<Api>): ModelOption {
  return {
    provider: model.provider,
    id: model.id,
    name: model.name,
    shortName: shortNameOf(model.id),
    // pi lists only "off" for a model without reasoning, which is no control.
    thinkingLevels: model.reasoning ? [...getSupportedThinkingLevels(model)] : [],
  };
}

/** `undefined` when pi's settings name none or cannot be read. */
async function piDefaultModel(agentDir: string): Promise<ModelRef | undefined> {
  try {
    const text = await readFile(join(agentDir, "settings.json"), "utf8");
    const { defaultProvider, defaultModel } = PiSettingsSchema.parse(JSON.parse(text));
    return { provider: defaultProvider, id: defaultModel };
  } catch {
    return undefined;
  }
}

export async function listPiModels({
  models,
  agentDir,
}: {
  models: Pick<Models, "getAvailable">;
  agentDir: string;
}): Promise<Result<HarnessModels, StartFailure>> {
  try {
    const [available, wanted] = await Promise.all([
      models.getAvailable(),
      piDefaultModel(agentDir),
    ]);
    const options = available.map(toOption);
    const listed = options.some(
      (option) => option.provider === wanted?.provider && option.id === wanted.id,
    );
    return ok({ models: options, defaultModel: listed && wanted !== undefined ? wanted : null });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return err({
      kind: "unavailable",
      reason: `pi's models could not be read: ${message}`,
      fixHint: `Check ${authJsonPath(agentDir)}, or log in again with \`pi\` in a terminal.`,
    });
  }
}
