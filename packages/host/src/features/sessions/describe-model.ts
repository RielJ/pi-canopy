/** A pi model as the protocol lists it. */
import { getSupportedThinkingLevels, type Api, type Model } from "@earendil-works/pi-ai";
import type { ResultIn, ServerToHost } from "@/features/protocol/messages";

export type ListedModel = ResultIn<typeof ServerToHost, "models.list">["models"][number];

export function describeModel(model: Model<Api>): ListedModel {
  return {
    provider: model.provider,
    modelId: model.id,
    ...(model.name && model.name !== model.id ? { name: model.name } : {}),
    reasoning: model.reasoning,
    ...(Number.isInteger(model.contextWindow) && model.contextWindow > 0
      ? { contextWindow: model.contextWindow }
      : {}),
    thinkingLevels: getSupportedThinkingLevels(model),
  };
}
