/**
 * `GET /api/models` (spec §5.4): chat models whose provider has credentials. pi-ai's
 * `Models.getAvailable()` filters by `checkAuth` (credential store, then ambient env), so a provider
 * missing from `auth.json` is hidden (spec §7). With no provider at all, startup says how to log in.
 */
import type { Model, Api } from "@earendil-works/pi-ai";
import { apiRoutes, type ListModelsResponse } from "@pi-canopy/shared/api/endpoints";
import type { ModelInfo } from "@pi-canopy/shared/api/views";
import type { ServerFeature } from "./feature";

/** `claude-opus-5-5` → `opus-5-5`; other ids unchanged. The card footer shows it (FR-14). */
export function shortNameOf(id: string): string {
  return id.startsWith("claude-") ? id.slice("claude-".length) : id;
}

function toModelInfo(model: Model<Api>): ModelInfo {
  return {
    provider: model.provider,
    id: model.id,
    name: model.name,
    shortName: shortNameOf(model.id),
    contextWindow: model.contextWindow,
    maxTokens: model.maxTokens,
    reasoning: model.reasoning,
  };
}

export const modelsFeature: ServerFeature = {
  name: "models",
  routes: ({ api, models, modelConfig }) => {
    api.get(apiRoutes.listModels.path, async (c) => {
      const available = await models.getAvailable();
      const infos = available.map(toModelInfo);
      const wanted = modelConfig.defaultModel;
      const defaultModel =
        wanted !== undefined &&
        infos.some((info) => info.provider === wanted.provider && info.id === wanted.id)
          ? { provider: wanted.provider, id: wanted.id }
          : null;
      return c.json({ models: infos, defaultModel } satisfies ListModelsResponse);
    });
  },
  // Without this, the first sign of a missing login is a failed turn ("Provider is not configured").
  // auth.json is read on every request, so a login takes effect without a restart.
  listening: async ({ models, log }) => {
    const available = await models.getAvailable().catch((error: unknown) => {
      log.warn({ err: error }, "could not read pi's model credentials");
      return null;
    });
    if (available === null || available.length > 0) return;
    log.warn(
      "pi is not logged in to any model provider, so no turn can run. Log in with " +
        "`pi auth login <provider>` (for example `pi auth login anthropic`), or set the " +
        "provider's API key variable (such as ANTHROPIC_API_KEY) before starting pi-canopy. " +
        "No restart is needed after a login.",
    );
  },
};
