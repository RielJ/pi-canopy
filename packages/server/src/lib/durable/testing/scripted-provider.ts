import type { AssistantMessage, Message, ToolCall } from "@earendil-works/pi-ai";
import { createModels, type MutableModels, type Provider } from "@earendil-works/pi-ai/models";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  type FauxContentBlock,
} from "@earendil-works/pi-ai/providers/faux";
import { getCurrentTools } from "@earendil-works/pi-ai/utils/transcript";
import type { ModelRef } from "@earendil-works/pi-durable";

/** One model request the scripted provider received, copied at receipt so later edits cannot change it. */
export type CapturedRequest = {
  /** 0-based order of the request across the provider's lifetime. */
  readonly index: number;
  readonly modelId: string;
  /** pi-ai `sessionId` (Durable's per-conversation `pi.provider` identity). */
  readonly sessionId: string | undefined;
  /** The normalized request messages, system messages included. */
  readonly messages: readonly Message[];
  /** The names of the tool definitions the request carried, in order. */
  readonly toolNames: readonly string[];
  /** UTF-8 bytes of the JSON tool definitions (name, description, parameters) the request carried. */
  readonly toolBytes: number;
};

/** A scripted answer: a fixed message, or a function of the request that produced it. */
export type ScriptStep =
  | AssistantMessage
  | ((request: CapturedRequest) => AssistantMessage | Promise<AssistantMessage>);

export type ScriptedProvider = {
  /** pi-ai `Models` with only the scripted provider installed. Pass it as `HarnessOptions.models`. */
  readonly models: MutableModels;
  readonly provider: Provider;
  /** The conversation model to configure: `{ provider: "faux", modelId: "faux-1" }` by default. */
  readonly model: ModelRef;
  /** Every request so far, oldest first. */
  readonly requests: readonly CapturedRequest[];
  /** Append answers; each request consumes the oldest. A request with none queued gets a provider error. */
  enqueue(...steps: ScriptStep[]): void;
  /** Answers still queued. */
  pending(): number;
};

export type ScriptedProviderOptions = {
  readonly modelId?: string;
  readonly contextWindow?: number;
  readonly maxTokens?: number;
  /** More models on the same provider, with the same limits; `modelId` stays the first. */
  readonly extraModelIds?: readonly string[];
};

/**
 * A no-network model provider for Durable integration tests. Wraps pi-ai's faux provider
 * (`@earendil-works/pi-ai/providers/faux`), which streams the scripted message and estimates usage
 * at 4 characters per token, and records every request it receives.
 */
export function createScriptedProvider(options: ScriptedProviderOptions = {}): ScriptedProvider {
  const modelId = options.modelId ?? "faux-1";
  const faux = fauxProvider({
    models: [modelId, ...(options.extraModelIds ?? [])].map((id) => ({
      id,
      contextWindow: options.contextWindow ?? 128_000,
      maxTokens: options.maxTokens ?? 16_384,
    })),
  });
  const models = createModels();
  models.setProvider(faux.provider);
  const requests: CapturedRequest[] = [];

  const enqueue = (...steps: ScriptStep[]): void => {
    faux.appendResponses(
      steps.map((step) => async (context, streamOptions, _state, requestModel) => {
        const tools = getCurrentTools(context.messages);
        const request: CapturedRequest = {
          index: requests.length,
          modelId: requestModel.id,
          sessionId: streamOptions?.sessionId,
          messages: structuredClone(context.messages),
          toolNames: tools.map((tool) => tool.name),
          toolBytes: Buffer.byteLength(JSON.stringify(tools)),
        };
        requests.push(request);
        return typeof step === "function" ? step(request) : step;
      }),
    );
  };

  return {
    models,
    provider: faux.provider,
    model: { provider: faux.provider.id, modelId },
    requests,
    enqueue,
    pending: () => faux.getPendingResponseCount(),
  };
}

/** A final text answer. */
export function answer(text: string): AssistantMessage {
  return fauxAssistantMessage(text);
}

/** An answer that calls tools; `stopReason` is `toolUse`. */
export function callTools(...calls: ToolCall[]): AssistantMessage {
  const content: FauxContentBlock[] = calls;
  return fauxAssistantMessage(content, { stopReason: "toolUse" });
}

/** One tool call block for `callTools`. */
export function toolCall(name: string, args: ToolCall["arguments"], id?: string): ToolCall {
  return fauxToolCall(name, args, id === undefined ? undefined : { id });
}

/** A text block, for answers mixing text and tool calls. */
export const text = fauxText;

/** Text of every `toolResult` message in a request, in order. */
export function toolResultTexts(request: CapturedRequest): string[] {
  return request.messages.flatMap((message) =>
    message.role === "toolResult"
      ? [message.content.flatMap((item) => (item.type === "text" ? [item.text] : [])).join("")]
      : [],
  );
}
