/**
 * A pi model provider that answers from a script, for tests (spikes/sp6.md). It registers through
 * `pi.registerProvider` from an inline extension factory, so a real `AgentSession` runs the real
 * agent loop and tools while nothing reaches the network.
 */
import {
  type AssistantMessage,
  createAssistantMessageEventStream,
  getCurrentSystemPrompt,
  getCurrentTools,
  type JsonObject,
  type ToolCall,
} from "@earendil-works/pi-ai";
import type { ExtensionFactory, ProviderConfig } from "@earendil-works/pi-coding-agent";

export const SCRIPTED_PROVIDER = "scripted";
export const SCRIPTED_MODEL = "s1";
export const SCRIPTED_MODEL_REF = { provider: SCRIPTED_PROVIDER, modelId: SCRIPTED_MODEL } as const;
/** A reasoning model that supports `xhigh` but not `max`, for the thinking picker. */
export const SCRIPTED_REASONING_MODEL_REF = { provider: SCRIPTED_PROVIDER, modelId: "s2" } as const;
/**
 * A model with a 12 s prompt cache, so pi's cache warmer checks 2 s after a request (SP7). Answer
 * with 100k input tokens to make warming worth it in pi's sums.
 */
export const SCRIPTED_CACHING_MODEL_REF = { provider: SCRIPTED_PROVIDER, modelId: "s3" } as const;
const SCRIPTED_API = "scripted-api";

export interface ScriptedUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export type ScriptStep =
  | {
      kind: "text";
      text: string;
      usage?: Partial<ScriptedUsage>;
      delayMs?: number;
      /** Wait this long after every 8 characters, so the text grows on screen. */
      chunkDelayMs?: number;
    }
  | {
      kind: "tools";
      calls: { name: string; arguments: JsonObject; id?: string }[];
      text?: string;
      usage?: Partial<ScriptedUsage>;
      delayMs?: number;
    }
  /** The provider fails: the answer ends with `stopReason: "error"` and this message. */
  | { kind: "error"; message: string; usage?: Partial<ScriptedUsage>; delayMs?: number };

/** One provider request, as the model would have seen it. */
export interface ScriptedRequest {
  n: number;
  system: string;
  toolNames: string[];
  messageRoles: string[];
  sessionId: string | undefined;
  /** Text of the newest user message, for scripts keyed by prompt. */
  lastUserText: string;
  /** Assistant messages after the newest user message: the step of a multi-step script. */
  answersSinceUser: number;
  /** A cache-warming replay (`maxTokens: 1`), not a real turn. */
  warm: boolean;
}

type StreamSimple = NonNullable<ProviderConfig["streamSimple"]>;
type Stream = ReturnType<StreamSimple>;

export class ScriptedProvider {
  readonly requests: ScriptedRequest[] = [];
  private readonly queue: ScriptStep[] = [];
  /** Answers a request when the queue is empty. Default: a short text reply. */
  fallback: (request: ScriptedRequest) => ScriptStep = () => ({ kind: "text", text: "ok" });

  push(...steps: ScriptStep[]): void {
    this.queue.push(...steps);
  }

  /** Put this in `DefaultResourceLoader`'s `extensionFactories`. */
  readonly factory: ExtensionFactory = (pi) => {
    pi.registerProvider(SCRIPTED_PROVIDER, {
      name: "Scripted",
      baseUrl: "http://127.0.0.1:9",
      apiKey: "scripted-key",
      api: SCRIPTED_API,
      models: [
        {
          id: SCRIPTED_MODEL,
          name: "Scripted",
          reasoning: false,
          input: ["text"],
          cost: { input: 1, output: 1, cacheRead: 0.1, cacheWrite: 1 },
          contextWindow: 100_000,
          maxTokens: 4096,
        },
        {
          id: SCRIPTED_REASONING_MODEL_REF.modelId,
          name: "Scripted reasoning",
          reasoning: true,
          thinkingLevelMap: { xhigh: "xhigh" },
          input: ["text"],
          cost: { input: 1, output: 1, cacheRead: 0.1, cacheWrite: 1 },
          contextWindow: 200_000,
          maxTokens: 4096,
        },
        {
          id: SCRIPTED_CACHING_MODEL_REF.modelId,
          name: "Scripted caching",
          reasoning: false,
          input: ["text"],
          // At 100k prompt tokens: miss 1.9, warm 0.1, expected savings 0.185 (over pi's 0.05).
          cost: { input: 10, output: 10, cacheRead: 1, cacheWrite: 20 },
          promptCache: { short: 12, long: 12 },
          contextWindow: 200_000,
          maxTokens: 4096,
        },
      ],
      streamSimple: (model, context, options) => this.stream(model, context, options),
    });
  };

  private stream(...[model, context, options]: Parameters<StreamSimple>): Stream {
    const request: ScriptedRequest = {
      n: this.requests.length + 1,
      system: getCurrentSystemPrompt(context.messages),
      toolNames: getCurrentTools(context.messages).map((tool) => tool.name),
      messageRoles: context.messages.map((message) => message.role),
      sessionId: options?.sessionId,
      warm: options?.maxTokens === 1,
      ...lastUserTurn(context.messages),
    };
    this.requests.push(request);
    const step = this.queue.shift() ?? this.fallback(request);

    const usage: ScriptedUsage = {
      input: 100,
      output: 20,
      cacheRead: 0,
      cacheWrite: 0,
      ...step.usage,
    };
    const message: AssistantMessage = {
      role: "assistant",
      content: [],
      api: model.api,
      provider: model.provider,
      model: model.id,
      usage: {
        ...usage,
        totalTokens: usage.input + usage.output + usage.cacheRead + usage.cacheWrite,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "stop",
      timestamp: Date.now(),
    };
    const stream = createAssistantMessageEventStream();
    // Push from a later task so the caller attaches to the stream first (sp6.md).
    queueMicrotask(() => {
      void (async () => {
        if (step.delayMs) await sleep(step.delayMs, options?.signal);
        stream.push({ type: "start", partial: snapshot(message) });
        // An aborted request ends the way a real provider's does: an `aborted` error.
        if (options?.signal?.aborted) {
          message.stopReason = "aborted";
          stream.push({ type: "error", reason: "aborted", error: message });
          stream.end(message);
          return;
        }
        if (step.kind === "error") {
          message.stopReason = "error";
          message.errorMessage = step.message;
          stream.push({ type: "error", reason: "error", error: message });
          stream.end(message);
          return;
        }
        const text = step.text;
        if (text !== undefined) {
          const index = message.content.length;
          const block = { type: "text" as const, text: "" };
          message.content.push(block);
          stream.push({ type: "text_start", contentIndex: index, partial: snapshot(message) });
          for (const chunk of text.match(/[\s\S]{1,8}/g) ?? []) {
            block.text += chunk;
            stream.push({
              type: "text_delta",
              contentIndex: index,
              delta: chunk,
              partial: snapshot(message),
            });
            if (step.kind === "text" && step.chunkDelayMs && !options?.signal?.aborted) {
              await sleep(step.chunkDelayMs, options?.signal);
            }
          }
          stream.push({
            type: "text_end",
            contentIndex: index,
            content: text,
            partial: snapshot(message),
          });
        }
        if (step.kind === "tools") {
          step.calls.forEach((call, k) => {
            const index = message.content.length;
            const toolCall: ToolCall = {
              type: "toolCall",
              id: call.id ?? `call_${request.n}_${k}`,
              name: call.name,
              arguments: call.arguments,
            };
            message.content.push({ ...toolCall, arguments: {} });
            stream.push({
              type: "toolcall_start",
              contentIndex: index,
              partial: snapshot(message),
            });
            stream.push({
              type: "toolcall_delta",
              contentIndex: index,
              delta: JSON.stringify(call.arguments),
              partial: snapshot(message),
            });
            message.content[index] = toolCall;
            stream.push({
              type: "toolcall_end",
              contentIndex: index,
              toolCall,
              partial: snapshot(message),
            });
          });
          message.stopReason = "toolUse";
          stream.push({ type: "done", reason: "toolUse", message });
        } else {
          stream.push({ type: "done", reason: "stop", message });
        }
        stream.end(message);
      })();
    });
    return stream;
  }
}

type ContextMessage = Parameters<StreamSimple>[1]["messages"][number];

function lastUserTurn(
  messages: readonly ContextMessage[],
): Pick<ScriptedRequest, "lastUserText" | "answersSinceUser"> {
  let answersSinceUser = 0;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role === "assistant") answersSinceUser += 1;
    if (message?.role !== "user") continue;
    const content = message.content;
    const lastUserText =
      typeof content === "string"
        ? content
        : content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
    return { lastUserText, answersSinceUser };
  }
  return { lastUserText: "", answersSinceUser };
}

/** Waits `ms`, or less when `signal` aborts first. */
function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });
}

function snapshot(message: AssistantMessage): AssistantMessage {
  return structuredClone(message);
}
