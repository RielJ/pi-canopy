import { type AnyModel, isModelType, type Models } from "@earendil-works/pi-ai";
import { type ModelConfig, modelKey } from "./model-config";

/**
 * Wrap pi-ai `Models` (`dist/models.d.ts:144-207`) so every chat model it hands out carries the configured
 * `contextWindow` / `maxTokens` overrides. pi-durable reads the window from `models.getModel(provider, modelId)`
 * (`dist/harness/generation.js:48`, `dist/harness/compaction.js:66,108`), so this is where the cap takes effect.
 *
 * Catalog reads (`getModel`, `getModels`, `*OfType`, `getAllModels`, `getAvailable*`) return capped chat models; image
 * and classifier models, models without an override, and every other method pass through unchanged. A capped model is
 * a fresh copy on each read; the source catalog entry is never mutated.
 */
export function createCappedModels({
  models,
  config,
}: {
  models: Models;
  config: Pick<ModelConfig, "modelLimits">;
}): Models {
  function cap<M extends AnyModel>(model: M): M {
    if (!isModelType(model, "chat")) return model;
    const limits = config.modelLimits[modelKey(model)];
    if (limits === undefined) return model;
    return {
      ...model,
      contextWindow: limits.contextWindow ?? model.contextWindow,
      maxTokens: limits.maxTokens ?? model.maxTokens,
    };
  }

  const capAll = <M extends AnyModel>(list: readonly M[]): readonly M[] => list.map(cap);

  return {
    getProviders: () => models.getProviders(),
    getProvider: (id) => models.getProvider(id),
    getModels: (provider) => capAll(models.getModels(provider)),
    getModel: (provider, id) => {
      const model = models.getModel(provider, id);
      return model === undefined ? undefined : cap(model);
    },
    getModelsOfType: (type, provider) => capAll(models.getModelsOfType(type, provider)),
    getModelOfType: (type, provider, id) => {
      const model = models.getModelOfType(type, provider, id);
      return model === undefined ? undefined : cap(model);
    },
    getAllModels: (provider) => capAll(models.getAllModels(provider)),
    refresh: (options) => models.refresh(options),
    checkAuth: (providerId, options) => models.checkAuth(providerId, options),
    getAvailable: async (providerId, options) =>
      capAll(await models.getAvailable(providerId, options)),
    getAvailableOfType: async (type, providerId, options) =>
      capAll(await models.getAvailableOfType(type, providerId, options)),
    getAllAvailable: async (providerId, options) =>
      capAll(await models.getAllAvailable(providerId, options)),
    getAuth: (providerOrModel: string | AnyModel, overrides) =>
      typeof providerOrModel === "string"
        ? models.getAuth(providerOrModel, overrides)
        : models.getAuth(providerOrModel, overrides),
    login: (providerId, type, interaction, options) =>
      models.login(providerId, type, interaction, options),
    logout: (providerId, options) => models.logout(providerId, options),
    stream: (model, context, options) => models.stream(model, context, options),
    complete: (model, context, options) => models.complete(model, context, options),
    streamSimple: (model, context, options) => models.streamSimple(model, context, options),
    completeSimple: (model, context, options) => models.completeSimple(model, context, options),
    streamDeferred: (model, handle, options) => models.streamDeferred(model, handle, options),
    fetchDeferred: (model, handle, options) => models.fetchDeferred(model, handle, options),
    cancelDeferred: (model, handle, options) => models.cancelDeferred(model, handle, options),
    generateImages: (model, context, options) => models.generateImages(model, context, options),
    classify: (model, context, options) => models.classify(model, context, options),
  };
}
