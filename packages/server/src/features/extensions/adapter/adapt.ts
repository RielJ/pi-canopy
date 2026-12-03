/**
 * Adapts one loaded pi extension onto pi-durable (FR-E5, E6, E9, E10). The result is a pi-durable
 * `Extension` named by `extensionId`; install one per adapted pi extension in the registry, and
 * pi-durable chains their hooks and sections in install order.
 *
 * | pi                   | pi-durable                                                   |
 * | -------------------- | ------------------------------------------------------------ |
 * | `registerTool`       | a tool (`replay: "unsafe"`)                                  |
 * | `before_agent_start` | a prompt section, rendered once per run; fired again with the run's prompt at its first request |
 * | `context`            | `GenerationTask.beforeRequest`                               |
 * | `tool_call`          | `ToolTask.beforeTool` (`{ block }`, or changed `arguments`)  |
 * | `tool_result`        | `ToolTask.afterTool`                                         |
 * | `session_before_compact` | `CompactionTask.beforeCompact` (`cancel` declines, `compaction.summary` replaces) |
 * | `before_provider_request` | `GenerationTask.beforeProviderRequest` (a returned value replaces the body) |
 * | `message_end`        | `GenerationTask.afterResponse`: assistant messages only; a replacement is skipped |
 * | `agent_end`          | `GenerationTask.afterRun`, with the run's messages                |
 * | `session_start/_shutdown` | `onSessionStart()` / `onSessionShutdown()`, called by the instance owner |
 *
 * A handler that throws disables this extension for that conversation until the run ends
 * (`afterRun`, or `endRun()` after a failed or aborted run), logs, and posts a system entry through
 * `postSystemEntry`; the run continues.
 */
import type { JsonValue } from "@earendil-works/chord/json";
import type { Context } from "@earendil-works/chord/context";
import {
  convertToLlm,
  DEFAULT_COMPACTION_SETTINGS,
  estimateTokens,
  SessionManager,
  type BeforeAgentStartUserEvent,
  type ContextEvent,
  type CustomToolCallEvent,
  type AgentEndEvent,
  type BeforeProviderRequestEvent,
  type Extension as PiExtension,
  type FileOperations,
  type MessageEndEvent,
  type SessionBeforeCompactEvent,
  type SessionShutdownEvent,
  type SessionStartEvent,
  type ToolResultEvent,
} from "@earendil-works/pi-coding-agent";
import {
  type CompactionHooks,
  CompactionTask,
  type ConversationId,
  defineExtension,
  defineTool,
  type Extension,
  GenerationTask,
  hook,
  type HookApi,
  type HookRegistration,
  type JsonObject,
  type PromptSection,
  type RunSummary,
  type ToolExecutionResult,
  type ToolHookCall,
  type ToolRegistration,
  ToolTask,
} from "@earendil-works/pi-durable";
import type { AssistantMessage, Message, Models } from "@earendil-works/pi-ai";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { classify } from "../recorder/record";
import { createExtensionContext, createSkipLog, type SkipLog } from "./context";

/** What the model reads for an extension tool call cut off by a crash (FR-E9). */
export const INTERRUPTED_TEXT = "Interrupted by a server restart; the tool may have partly run.";

/** Asks the host to write a system entry into the conversation (FR-E10). Hooks cannot commit. */
export type PostSystemEntry = (entry: {
  readonly conversationId: ConversationId;
  readonly extensionId: string;
  readonly text: string;
}) => void | Promise<void>;

export type AdaptExtensionInput = {
  /** One `Extension` from `loadExtensionAt(path).extensions`. */
  readonly extension: PiExtension;
  /** Stable id; the pi-durable extension name and the prompt section key derive from it. */
  readonly extensionId: string;
  /** The thread's worktree (or repo path): `ctx.cwd` for handlers and tools. */
  readonly cwd: string;
  /**
   * `ctx.sessionManager.getSessionId()` for every handler and tool call: the thread id. Stable per
   * thread so state an extension keys on it (pi-agent-browser's browser) is reused, not leaked.
   */
  readonly sessionId: string;
  readonly log: (line: string) => void;
  /**
   * Where "skipped (not supported on the server)" lines go: one per skipped API, so debug level.
   * Default: `log`.
   */
  readonly debug?: (line: string) => void;
  readonly postSystemEntry: PostSystemEntry;
};

export type AdaptedExtension = {
  /** The CLI-only registrations this extension makes that the server skips (FR-E6), in order. */
  readonly skippedRegistrations: readonly string[];
  /** Tools, hooks and the section as one pi-durable extension, for `registry.install()`. */
  readonly extension: Extension;
  readonly tools: readonly ToolRegistration[];
  readonly hooks: readonly HookRegistration[];
  readonly sections: readonly PromptSection[];
  /** Fires `session_start` (reason `startup`). Call when the instance is created. */
  onSessionStart(): Promise<void>;
  /** Fires `session_shutdown` (reason `quit`). Call before the instance is dropped. */
  onSessionShutdown(): Promise<void>;
  /** Whether a throw disabled this extension in the conversation's current run (FR-E10). */
  isDisabled(conversationId: ConversationId): boolean;
  /**
   * Re-enables the extension and drops the cached section for the conversation. `afterRun` calls it
   * after an answered run; pi-durable never runs `afterRun` after a failed or aborted run, so the
   * run owner calls it then.
   */
  endRun(conversationId: ConversationId): void;
};

/**
 * Extension code is untyped JavaScript, so a tool's `execute` is called with the lenient context
 * from `createExtensionContext`. Method syntax makes the parameters bivariant, which lets pi's
 * typed `execute` be stored here without a cast; the return value is parsed before use.
 */
type LooseExecute = { call(...args: unknown[]): Promise<unknown> }["call"];

type Handler = NonNullable<ReturnType<PiExtension["handlers"]["get"]>>[number];
type CompactionRequest = Parameters<CompactionHooks["beforeCompact"]>[0];
type AgentMessage = Parameters<typeof convertToLlm>[0][number];
type Content = Message & { role: "toolResult" };

const contentSchema = z.array(
  z.discriminatedUnion("type", [
    z.object({ type: z.literal("text"), text: z.string() }),
    z.object({ type: z.literal("image"), data: z.string(), mimeType: z.string() }),
  ]),
);
const toolCallResultSchema = z.object({
  block: z.boolean().optional(),
  reason: z.string().optional(),
});
const toolResultResultSchema = z.object({
  content: contentSchema.optional(),
  details: z.unknown().optional(),
  isError: z.boolean().optional(),
});
const toolExecuteResultSchema = z.object({
  content: contentSchema,
  details: z.unknown().optional(),
});
const contextResultSchema = z.object({ messages: z.array(z.unknown()) });
const beforeCompactResultSchema = z.object({
  cancel: z.boolean().optional(),
  compaction: z.object({ summary: z.string() }).optional(),
});

/** pi's built-in file tools and the set each one's `path` argument lands in. */
const FILE_OP_OF_TOOL: Readonly<Record<string, keyof FileOperations>> = {
  read: "read",
  write: "written",
  edit: "edited",
};

/** pi's `CompactionPreparation.fileOps`: the paths the summarized tool calls read, wrote, edited. */
function fileOpsOf(messages: readonly Message[]): FileOperations {
  const ops: FileOperations = { read: new Set(), written: new Set(), edited: new Set() };
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const part of message.content) {
      if (part.type !== "toolCall") continue;
      const set = FILE_OP_OF_TOOL[part.name];
      const path = part.arguments["path"];
      if (set !== undefined && typeof path === "string") ops[set].add(path);
    }
  }
  return ops;
}
const beforeAgentStartResultSchema = z.object({
  systemPrompt: z.string().optional(),
  message: z.object({ content: z.union([z.string(), contentSchema]) }).optional(),
});

const MESSAGE_ROLES: ReadonlySet<string> = new Set([
  "system",
  "user",
  "assistant",
  "toolResult",
  "custom",
  "bashExecution",
  "branchSummary",
  "compactionSummary",
]);

/**
 * pi's `context` handlers return `AgentMessage[]`. Checks the role only; `convertToLlm` maps the
 * pi-only roles and the provider rejects a malformed message.
 */
function isAgentMessage(value: unknown): value is AgentMessage {
  return (
    typeof value === "object" &&
    value !== null &&
    "role" in value &&
    typeof value.role === "string" &&
    MESSAGE_ROLES.has(value.role)
  );
}

function toJson(value: unknown): JsonValue | undefined {
  if (value === undefined) return undefined;
  try {
    const text = JSON.stringify(value);
    return text === undefined ? undefined : JSON.parse(text);
  } catch {
    return undefined;
  }
}

function toJsonObject(value: unknown): JsonObject | undefined {
  const json = toJson(value);
  return typeof json === "object" && json !== null && !Array.isArray(json) ? json : undefined;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function textOutput(text: string): Content["content"] {
  return [{ type: "text", text }];
}

function sectionKey(extensionId: string): string {
  return `extension-${extensionId.toLowerCase().replaceAll(/[^a-z0-9_-]+/g, "-")}`;
}

export function adaptExtension(input: AdaptExtensionInput): AdaptedExtension {
  const { extension: pi, extensionId, cwd, log, postSystemEntry } = input;
  const skip: SkipLog = createSkipLog({ extensionId, log: input.debug ?? log });
  // An empty in-memory session: pi-canopy's transcript lives in Durable, not in pi's JSONL.
  let sessionManager: SessionManager | undefined;
  const session = (): SessionManager =>
    (sessionManager ??= SessionManager.inMemory(cwd, { id: input.sessionId }));
  const skippedRegistrations = classify([pi]).skipped;
  for (const api of skippedRegistrations) skip(api);

  const ownTools = new Set(pi.tools.keys());
  const disabledIn = new Set<ConversationId>();
  const sectionCache = new Map<ConversationId, string | undefined>();
  /** Conversations whose current run already fired `before_agent_start` with its prompt. */
  const promptedRuns = new Set<ConversationId>();

  function endRun(conversationId: ConversationId): void {
    disabledIn.delete(conversationId);
    sectionCache.delete(conversationId);
    promptedRuns.delete(conversationId);
  }
  const handlersOf = (event: string): readonly Handler[] => pi.handlers.get(event) ?? [];

  function disable(conversationId: ConversationId, event: string, error: unknown): void {
    if (disabledIn.has(conversationId)) return;
    disabledIn.add(conversationId);
    const text = `Extension ${extensionId} threw in ${event} and is disabled for the rest of this run: ${errorText(error)}`;
    log(text);
    void Promise.resolve()
      .then(() => postSystemEntry({ conversationId, extensionId, text }))
      .catch((postError: unknown) =>
        log(`extension ${extensionId}: system entry failed: ${errorText(postError)}`),
      );
  }

  /** Runs one handler; a throw disables the extension in `conversationId`. */
  async function invoke(input: {
    readonly handler: Handler;
    readonly event: { readonly type: string };
    readonly conversationId: ConversationId;
    readonly signal?: AbortSignal;
    readonly models?: Models;
  }): Promise<{ readonly ok: true; readonly value: unknown } | { readonly ok: false }> {
    const ctx = createExtensionContext({
      cwd,
      skip,
      session,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
      ...(input.models === undefined ? {} : { models: input.models }),
    });
    try {
      return { ok: true, value: await input.handler(input.event, ctx) };
    } catch (error) {
      disable(input.conversationId, input.event.type, error);
      return { ok: false };
    }
  }

  async function beforeTool(call: ToolHookCall, conversationId: ConversationId, context: Context) {
    const event = {
      type: "tool_call",
      toolCallId: call.id,
      toolName: call.name,
      input: structuredClone(call.arguments),
    } satisfies CustomToolCallEvent;
    for (const handler of handlersOf("tool_call")) {
      if (disabledIn.has(conversationId)) return undefined;
      const result = await invoke({
        handler,
        event,
        conversationId,
        ...(context.abortSignal === undefined ? {} : { signal: context.abortSignal }),
      });
      if (!result.ok) return undefined;
      const parsed = toolCallResultSchema.safeParse(result.value);
      if (parsed.success && parsed.data.block === true) {
        return { block: parsed.data.reason ?? `Blocked by extension ${extensionId}.` };
      }
    }
    // pi lets a `tool_call` handler change `event.input` in place.
    if (isDeepStrictEqual(event.input, call.arguments)) return undefined;
    const changed = toJsonObject(event.input);
    return changed === undefined ? undefined : { arguments: changed };
  }

  async function afterTool(
    call: ToolHookCall,
    original: ToolExecutionResult,
    conversationId: ConversationId,
  ): Promise<ToolExecutionResult | undefined> {
    let result = original;
    let replaced = false;
    // FR-E9: the Harness writes an `interrupted` diagnostic for an unsafe call cut off by a crash,
    // and the model reads diagnostics as `<harness>[error] message</harness>`. Reword it.
    if (ownTools.has(call.name) && result.diagnostics?.some((d) => d.code === "interrupted")) {
      result = {
        ...result,
        isError: true,
        diagnostics: result.diagnostics.map((d) =>
          d.code === "interrupted" ? { ...d, message: INTERRUPTED_TEXT } : d,
        ),
      };
      replaced = true;
    }
    // Handlers may replace `details` with any value; it is converted to JSON at the end.
    const initialDetails: unknown = result.details;
    const event = {
      type: "tool_result",
      toolCallId: call.id,
      toolName: call.name,
      input: structuredClone(call.arguments),
      content: [...(result.output ?? [])],
      details: initialDetails,
      isError: result.isError ?? false,
    } satisfies ToolResultEvent;
    let changed = false;
    for (const handler of handlersOf("tool_result")) {
      if (disabledIn.has(conversationId)) break;
      const outcome = await invoke({ handler, event, conversationId });
      if (!outcome.ok) break;
      const parsed = toolResultResultSchema.safeParse(outcome.value);
      if (!parsed.success) continue;
      if (parsed.data.content !== undefined) event.content = parsed.data.content;
      if (parsed.data.details !== undefined) event.details = parsed.data.details;
      if (parsed.data.isError !== undefined) event.isError = parsed.data.isError;
      changed = true;
    }
    if (changed) {
      const details = toJson(event.details);
      return {
        ...result,
        output: event.content,
        isError: event.isError,
        ...(details === undefined ? {} : { details }),
      };
    }
    return replaced ? result : undefined;
  }

  /**
   * pi fires `before_agent_start` with the user's prompt before each run, and extensions keep it:
   * the memory extension confirms "remember this" against it. The section renders without the
   * prompt, so its text stays the same from run to run; this second firing at the run's first
   * request gives the handlers the prompt, and its results are dropped. Durable renders sections
   * before that request's `beforeRequest`, so the prompt is the last one the handlers see
   * (adapt.test.ts, prompt.js).
   */
  async function promptRun(messages: readonly Message[], conversationId: ConversationId) {
    if (promptedRuns.has(conversationId)) return;
    promptedRuns.add(conversationId);
    const last = messages.findLast((message) => message.role === "user");
    const content = last?.role === "user" ? last.content : "";
    const prompt =
      typeof content === "string"
        ? content
        : content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
    const event = agentStartEvent(prompt);
    for (const handler of handlersOf("before_agent_start")) {
      if (disabledIn.has(conversationId)) return;
      const outcome = await invoke({ handler, event, conversationId });
      if (!outcome.ok) return;
    }
  }

  async function beforeRequest(messages: readonly Message[], conversationId: ConversationId) {
    if (handlersOf("before_agent_start").length > 0) await promptRun(messages, conversationId);
    if (handlersOf("context").length === 0) return undefined;
    if (disabledIn.has(conversationId)) return undefined;
    const event: ContextEvent = { type: "context", messages: structuredClone([...messages]) };
    let changed = false;
    for (const handler of handlersOf("context")) {
      const outcome = await invoke({ handler, event, conversationId });
      if (!outcome.ok) return undefined;
      const parsed = contextResultSchema.safeParse(outcome.value);
      if (!parsed.success) continue;
      event.messages = parsed.data.messages.filter(isAgentMessage);
      changed = true;
    }
    return changed ? { messages: convertToLlm(event.messages) } : undefined;
  }

  /**
   * pi's `session_before_compact`, from what pi-durable hands `beforeCompact`. pi-durable picks the
   * cut itself, so there is no split turn, no session entries and no earlier summary to pass; the
   * token count is pi's estimate over the summarized messages.
   */
  async function beforeCompact(input: {
    readonly compaction: CompactionRequest;
    readonly conversationId: ConversationId;
    readonly models: Models;
    readonly signal: AbortSignal | undefined;
  }): Promise<{ readonly decline: true } | { readonly summary: string } | undefined> {
    const { compaction, conversationId } = input;
    if (disabledIn.has(conversationId)) return undefined;
    const messages = structuredClone([...compaction.messages]);
    const event = {
      type: "session_before_compact",
      preparation: {
        firstKeptEntryId: String(compaction.firstKept),
        messagesToSummarize: messages,
        turnPrefixMessages: [],
        isSplitTurn: false,
        tokensBefore: messages.reduce((sum, message) => sum + estimateTokens(message), 0),
        fileOps: fileOpsOf(messages),
        settings: { ...DEFAULT_COMPACTION_SETTINGS },
      },
      branchEntries: [],
      ...(compaction.instructions === undefined
        ? {}
        : { customInstructions: compaction.instructions }),
      reason: compaction.reason,
      willRetry: compaction.reason === "overflow",
      signal: input.signal ?? new AbortController().signal,
    } satisfies SessionBeforeCompactEvent;
    for (const handler of handlersOf("session_before_compact")) {
      const outcome = await invoke({
        handler,
        event,
        conversationId,
        models: input.models,
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      });
      if (!outcome.ok) return undefined;
      const parsed = beforeCompactResultSchema.safeParse(outcome.value);
      if (!parsed.success) continue;
      if (parsed.data.cancel === true) return { decline: true };
      if (parsed.data.compaction !== undefined) return { summary: parsed.data.compaction.summary };
    }
    return undefined;
  }

  /** pi's `before_provider_request` chain: each handler sees the body so far; a value replaces it. */
  async function beforeProviderRequest(input: {
    readonly payload: unknown;
    readonly api: HookApi;
  }): Promise<{ readonly payload: unknown } | undefined> {
    const { conversationId, models } = input.api;
    let payload = input.payload;
    let changed = false;
    for (const handler of handlersOf("before_provider_request")) {
      if (disabledIn.has(conversationId)) break;
      const event = {
        type: "before_provider_request",
        payload,
      } satisfies BeforeProviderRequestEvent;
      const outcome = await invoke({ handler, event, conversationId, models });
      if (!outcome.ok) break;
      if (outcome.value === undefined) continue;
      payload = outcome.value;
      changed = true;
    }
    return changed ? { payload } : undefined;
  }

  /** pi's `message_end` for one terminal assistant message. pi-durable cannot replace it. */
  async function messageEnd(message: AssistantMessage, api: HookApi): Promise<void> {
    const { conversationId, models } = api;
    const event = {
      type: "message_end",
      message: structuredClone(message),
    } satisfies MessageEndEvent;
    for (const handler of handlersOf("message_end")) {
      if (disabledIn.has(conversationId)) return;
      const outcome = await invoke({ handler, event, conversationId, models });
      if (!outcome.ok) return;
      if (outcome.value !== undefined) skip("message_end replacement message");
    }
  }

  /** The run's model messages, first entry to last, as `afterRun`'s `RunSummary` bounds them. */
  async function runMessages(run: RunSummary, api: HookApi, context: Context): Promise<Message[]> {
    const messages: Message[] = [];
    let cursor: Parameters<HookApi["entries"]>[2];
    do {
      const page = await api.entries(
        { minEntryId: run.first, maxEntryId: run.last, order: "ascending" },
        100,
        cursor,
        context,
      );
      for (const entry of page.items) messages.push(...(entry.model ?? []));
      cursor = page.next;
    } while (cursor !== undefined);
    return messages;
  }

  /** pi's `agent_end` when a run answered. pi-durable runs no `afterRun` after a failure or abort. */
  async function agentEnd(run: RunSummary, api: HookApi, context: Context): Promise<void> {
    const { conversationId, models } = api;
    if (disabledIn.has(conversationId)) return;
    const event = {
      type: "agent_end",
      messages: await runMessages(run, api, context),
    } satisfies AgentEndEvent;
    for (const handler of handlersOf("agent_end")) {
      const outcome = await invoke({ handler, event, conversationId, models });
      if (!outcome.ok) return;
    }
  }

  // pi lists each active tool's `promptGuidelines` in its system prompt's rules, deduplicated.
  // Constant for the extension's life, so the cache prefix holds.
  const guidelines = [
    ...new Set(
      [...pi.tools.values()]
        .flatMap(({ definition }) => definition.promptGuidelines ?? [])
        .map((rule) => rule.trim())
        .filter((rule) => rule !== ""),
    ),
  ];
  const guidelinesText =
    guidelines.length === 0 ? undefined : guidelines.map((rule) => `- ${rule}`).join("\n");

  function agentStartEvent(prompt: string): BeforeAgentStartUserEvent {
    return {
      type: "before_agent_start",
      messageType: "user",
      prompt,
      systemPrompt: "",
      systemPromptOptions: {
        cwd,
        selectedTools: [],
        hiddenTools: [],
        toolSnippets: {},
        toolGuidelines: {},
        promptGuidelines: [],
        appendSystemPrompt: "",
        sections: {},
        contextFiles: [],
        skills: [],
      },
    };
  }

  async function renderSection(conversationId: ConversationId): Promise<string | undefined> {
    if (disabledIn.has(conversationId)) return undefined;
    if (sectionCache.has(conversationId)) return sectionCache.get(conversationId);
    if (handlersOf("before_agent_start").length === 0) return guidelinesText;
    // Without the user's prompt, so the section's text does not change with it; `promptRun`
    // passes the prompt.
    const event = agentStartEvent("");
    const parts: string[] = guidelinesText === undefined ? [] : [guidelinesText];
    for (const handler of handlersOf("before_agent_start")) {
      const outcome = await invoke({ handler, event, conversationId });
      if (!outcome.ok) return undefined;
      const parsed = beforeAgentStartResultSchema.safeParse(outcome.value);
      if (!parsed.success) continue;
      // The base prompt is "", so a returned prompt is the extension's addition.
      if (parsed.data.systemPrompt !== undefined) parts.push(parsed.data.systemPrompt.trim());
      const content = parsed.data.message?.content;
      if (typeof content === "string") parts.push(content.trim());
      else for (const part of content ?? []) if (part.type === "text") parts.push(part.text.trim());
    }
    const text = parts.filter((part) => part !== "").join("\n\n");
    const rendered = text === "" ? undefined : text;
    sectionCache.set(conversationId, rendered);
    return rendered;
  }

  const tools: ToolRegistration[] = [...pi.tools.entries()].map(([name, registered]) => {
    const definition = registered.definition;
    const execute: LooseExecute = definition.execute;
    return defineTool({
      name,
      description: definition.description,
      parameters: definition.parameters,
      replay: "unsafe",
      execute: async (args, api, context) => {
        if (disabledIn.has(api.conversationId)) {
          return {
            output: textOutput(`Extension ${extensionId} is disabled for the rest of this run.`),
            isError: true,
          };
        }
        const ctx = createExtensionContext({
          cwd,
          skip,
          session,
          models: api.models,
          ...(context.abortSignal === undefined ? {} : { signal: context.abortSignal }),
        });
        try {
          const value = await execute.call(
            definition,
            api.callId,
            args,
            context.abortSignal,
            undefined,
            ctx,
          );
          const parsed = toolExecuteResultSchema.safeParse(value);
          if (!parsed.success) {
            return {
              output: textOutput(`Extension tool ${name} returned an invalid result.`),
              isError: true,
            };
          }
          const details = toJson(parsed.data.details);
          return { output: parsed.data.content, ...(details === undefined ? {} : { details }) };
        } catch (error) {
          return { output: textOutput(errorText(error)), isError: true };
        }
      },
    });
  });

  const hooks: HookRegistration[] = [
    hook(ToolTask, {
      ...(handlersOf("tool_call").length === 0
        ? {}
        : { beforeTool: (call, api, context) => beforeTool(call, api.conversationId, context) }),
      afterTool: (call, result, api) => afterTool(call, result, api.conversationId),
    }),
    hook(GenerationTask, {
      ...(handlersOf("context").length === 0 && handlersOf("before_agent_start").length === 0
        ? {}
        : { beforeRequest: (request, api) => beforeRequest(request.messages, api.conversationId) }),
      ...(handlersOf("before_provider_request").length === 0
        ? {}
        : {
            beforeProviderRequest: (request, api) =>
              beforeProviderRequest({ payload: request.payload, api }),
          }),
      ...(handlersOf("message_end").length === 0
        ? {}
        : { afterResponse: (message, api) => messageEnd(message, api) }),
      afterRun: async (run, api, context) => {
        if (handlersOf("agent_end").length > 0) await agentEnd(run, api, context);
        endRun(api.conversationId);
        return undefined;
      },
    }),
    ...(handlersOf("session_before_compact").length === 0
      ? []
      : [
          hook(CompactionTask, {
            beforeCompact: (compaction, api, context) =>
              beforeCompact({
                compaction,
                conversationId: api.conversationId,
                models: api.models,
                signal: context.abortSignal,
              }),
          }),
        ]),
  ];

  const sections: PromptSection[] =
    handlersOf("before_agent_start").length === 0 && guidelinesText === undefined
      ? []
      : [
          {
            key: sectionKey(extensionId),
            render: (prompt) => renderSection(prompt.conversationId),
          },
        ];

  async function fireSession(event: SessionStartEvent | SessionShutdownEvent): Promise<void> {
    for (const handler of handlersOf(event.type)) {
      try {
        await handler(event, createExtensionContext({ cwd, skip, session }));
      } catch (error) {
        log(`extension ${extensionId}: ${event.type} threw: ${errorText(error)}`);
      }
    }
  }

  return {
    skippedRegistrations,
    extension: defineExtension({ name: extensionId, tools, hooks, sections }),
    tools,
    hooks,
    sections,
    onSessionStart: () => fireSession({ type: "session_start", reason: "startup" }),
    onSessionShutdown: () => fireSession({ type: "session_shutdown", reason: "quit" }),
    isDisabled: (conversationId) => disabledIn.has(conversationId),
    endRun,
  };
}
