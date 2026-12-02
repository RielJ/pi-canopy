/**
 * One adapted instance set per thread (FR-E7, FR-E8). The Harness installs extensions once at
 * server start, but pi extensions keep state per thread and each thread enables its own set. So
 * this module installs one dispatcher `Extension` and keeps the per-thread instances itself:
 *
 * - Hooks (`beforeTool`, `afterTool`, `beforeRequest`) and the prompt section look up the
 *   conversation's instance and delegate to each adapted extension in order, chained the way
 *   pi-durable chains hooks of separate extensions.
 * - Tools: pi-durable has no per-request tool filter an extension can apply. A conversation's tool
 *   list comes from its stored `pi.agent` (`tools`, `modelTools`, `extensions`), which only a commit
 *   (`conversation.configure`) changes. So the dispatcher registers one tool per tool name in the
 *   `catalog` (every extension any thread may enable). A call runs the thread's own instance of the
 *   tool, or returns an error text when the thread has not enabled an extension with that tool.
 *
 * Lifecycle: the first hook, section or tool call of a run resolves `enabledFor(threadId)`, and
 * creates the instance (loading each extension again, firing `session_start`) unless the same set
 * is already live. `runEnded(threadId)` re-enables extensions a throw disabled and arms the idle
 * timer; after `idleMs` with no run the instance fires `session_shutdown` and is dropped.
 * `dispose()` shuts every instance down.
 *
 * Each instance loads its extensions again through `createFreshLoader` (`./fresh-load`), so
 * module-level state is per instance too, not only the factory's closure.
 */
import type { Context } from "@earendil-works/chord/context";
import {
  type AnyTask,
  type ConversationId,
  defineExtension,
  defineTool,
  type Extension,
  GenerationTask,
  hook,
  type HookApi,
  type HookRegistration,
  type HooksOf,
  type JsonObject,
  type PromptInput,
  type ToolExecutionResult,
  type ToolHookCall,
  type ToolRegistration,
  ToolTask,
} from "@earendil-works/pi-durable";
import type { Message } from "@earendil-works/pi-ai";
import { adaptExtension, type AdaptedExtension, type PostSystemEntry } from "../adapter/adapt";
import { createFreshLoader, type FreshLoader } from "./fresh-load";
import { hiddenTools, withoutTools } from "./offered-tools";

/** The dispatcher's pi-durable extension name and its prompt section key. */
export const EXTENSIONS_DISPATCHER = "pi-extensions";

export const DEFAULT_IDLE_MS = 600_000;

/** One extension a thread may enable: a stable id and the file or folder pi loads. */
export type ExtensionRef = { readonly id: string; readonly path: string };

/** What a thread runs with: its worktree (or repo path) and its enabled extensions, in order. */
export type ThreadExtensions = {
  /**
   * The working directory the thread's extensions run in. Undefined: the discuss scratch worktree
   * could not be made, so no extension loads and its tools refuse (tree-roles FR-S4).
   */
  readonly cwd: string | undefined;
  readonly extensions: readonly ExtensionRef[];
};

/** The levels the dispatcher logs at: `info` for one line per extension, `debug` for per-call detail. */
export type ExtensionLog = {
  info(line: string): void;
  warn(line: string): void;
  debug(line: string): void;
};

export type CreateExtensionInstancesInput = {
  /**
   * The extensions whose tools are registered once on the dispatcher: the ones some setting or
   * thread has switched on, never the whole detected set.
   */
  readonly catalog: readonly ExtensionRef[];
  /**
   * Tool names that canopy or pi-durable already provide. The dispatcher registers no tool with one
   * of these names, so an extension cannot shadow `read`, `bash`, `ask_user` and the like.
   */
  readonly reservedToolNames?: ReadonlySet<string>;
  /** The thread's extensions, read when a run starts. `undefined`: none (also for non-threads). */
  enabledFor(
    threadId: string,
  ): ThreadExtensions | undefined | Promise<ThreadExtensions | undefined>;
  readonly log: ExtensionLog;
  readonly postSystemEntry: PostSystemEntry;
  /** How long an instance outlives its last run. Default ten minutes. */
  readonly idleMs?: number;
  /**
   * FR-T5 (I23): called when a run opens a new instance, with the dispatcher's tool names and the
   * ones this thread did not enable. The caller stores them in the thread's `modelTools.remove`
   * outside the hook; hooks cannot commit.
   */
  hideTools?(
    conversationId: ConversationId,
    tools: { readonly dispatcherTools: ReadonlySet<string>; readonly hidden: readonly string[] },
  ): void;
};

export type ThreadInstance = {
  readonly adapted: readonly AdaptedExtension[];
};

export type ExtensionInstances = {
  /** The dispatcher: install it in the registry and select it by default. */
  readonly extension: Extension;
  /** The tool names the dispatcher registered at start; a tool not in it needs a restart (F19). */
  readonly toolNames: ReadonlySet<string>;
  /**
   * The conversation's instance, created at run start. Hooks, sections and tools call it; marks the
   * thread as running until `runEnded`. `undefined` after `dispose()`.
   */
  forThread(conversationId: ConversationId): Promise<ThreadInstance | undefined>;
  /**
   * Call after every run, answered, failed or aborted: pi-durable skips `afterRun` after a failed or
   * aborted run, and a throw disables an extension until its run ends. Arms the idle timer.
   */
  runEnded(threadId: string): void;
  /** Fires `session_shutdown` on every instance and stops creating new ones. */
  dispose(): Promise<void>;
};

type Instance = ThreadInstance & {
  /** The enabled set it was built from, to tell whether the next run can reuse it. */
  readonly key: string;
  /** Why every tool call refuses (FR-S4: no scratch worktree); undefined when tools run. */
  readonly refused?: string;
  readonly tools: ReadonlyMap<string, ToolRegistration>;
  /** Dispatcher tools this thread did not enable; every request strips them (`withoutTools`). */
  readonly hidden: ReadonlySet<string>;
  shutdown(): Promise<void>;
};

type Slot = {
  readonly conversationId: ConversationId;
  running: boolean;
  current: Promise<Instance | undefined>;
  timer?: ReturnType<typeof setTimeout>;
};

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Hook handlers of `registration` when it targets `task`; the adapter builds them with `hook()`. */
function isHookOf<K extends AnyTask>(
  task: K,
  registration: HookRegistration,
): registration is HookRegistration & { readonly handlers: Partial<HooksOf<K>> } {
  return registration.task === task.definition.name;
}

function toolHooks(instance: Instance) {
  return instance.adapted.flatMap((a) => a.hooks.filter((r) => isHookOf(ToolTask, r)));
}

function generationHooks(instance: Instance) {
  return instance.adapted.flatMap((a) => a.hooks.filter((r) => isHookOf(GenerationTask, r)));
}

/** The one info line an extension gets at start: tools registered and CLI-only calls skipped. */
function loadedLine(input: {
  readonly id: string;
  readonly tools: number;
  readonly templates: readonly AdaptedExtension[];
}): string {
  const skipped = input.templates.flatMap((a) => a.skippedRegistrations);
  const tools = `${input.tools} ${input.tools === 1 ? "tool" : "tools"}`;
  const calls =
    skipped.length === 0
      ? ""
      : `, ${skipped.length} CLI-only ${skipped.length === 1 ? "call" : "calls"} skipped (${skipped.join(", ")})`;
  return `extension ${input.id}: loaded, ${tools}${calls}`;
}

function keyOf(wanted: ThreadExtensions | undefined): string {
  return JSON.stringify(wanted === undefined ? [] : [wanted.cwd, wanted.extensions]);
}

/** FR-S4: an extension tool never falls back to the live project folder. */
export const NO_SCRATCH = "No scratch worktree; try again.";

const EMPTY: Instance = {
  key: keyOf(undefined),
  adapted: [],
  tools: new Map(),
  hidden: new Set(),
  shutdown: () => Promise.resolve(),
};

/** Loads `ref` once and adapts each `Extension` it holds; a load error is logged and skipped. */
async function loadAdapted(input: {
  readonly loader: FreshLoader;
  readonly ref: ExtensionRef;
  readonly cwd: string;
  /** `ctx.sessionManager.getSessionId()`: the thread id, so it is stable across calls. */
  readonly sessionId: string;
  readonly log: ExtensionLog;
  readonly postSystemEntry: PostSystemEntry;
}): Promise<AdaptedExtension[]> {
  const { loader, ref, cwd, sessionId, log, postSystemEntry } = input;
  const loaded = await loader.load(ref.path);
  if (loaded.error !== undefined) {
    log.warn(`extension ${ref.id}: load failed: ${loaded.error}`);
    return [];
  }
  return loaded.extensions.map((extension, index) =>
    adaptExtension({
      extension,
      extensionId: index === 0 ? ref.id : `${ref.id}-${index}`,
      cwd,
      sessionId,
      log: (line) => log.warn(line),
      debug: (line) => log.debug(line),
      postSystemEntry,
    }),
  );
}

export async function createExtensionInstances(
  input: CreateExtensionInstancesInput,
): Promise<ExtensionInstances> {
  const { catalog, enabledFor, log, postSystemEntry, idleMs = DEFAULT_IDLE_MS } = input;
  const reserved = input.reservedToolNames ?? new Set<string>();
  const slots = new Map<string, Slot>();
  // Idle instances still shutting down, by thread: the next instance starts after it (F24).
  const retiring = new Map<string, Promise<void>>();
  const loader = createFreshLoader();
  let closed = false;

  async function createInstance(
    wanted: { readonly cwd: string; readonly extensions: readonly ExtensionRef[] },
    key: string,
    threadId: string,
    hidden: ReadonlySet<string>,
  ): Promise<Instance> {
    const adapted: AdaptedExtension[] = [];
    for (const ref of wanted.extensions) {
      adapted.push(
        ...(await loadAdapted({
          loader,
          ref,
          cwd: wanted.cwd,
          sessionId: `canopy-thread-${threadId}`,
          log,
          postSystemEntry,
        })),
      );
    }
    for (const one of adapted) await one.onSessionStart();
    const tools = new Map<string, ToolRegistration>();
    for (const tool of adapted.flatMap((a) => a.tools)) {
      if (!tools.has(tool.name)) tools.set(tool.name, tool);
    }
    return {
      key,
      adapted,
      tools,
      hidden,
      shutdown: async () => {
        for (const one of adapted) await one.onSessionShutdown();
      },
    };
  }

  /** The instance for a new run: `previous` when the enabled set is unchanged, else a new one. */
  async function open(
    conversationId: ConversationId,
    previous: Instance | undefined,
  ): Promise<Instance> {
    const threadId = String(conversationId);
    try {
      const wanted = await enabledFor(threadId);
      const key = keyOf(wanted);
      if (previous?.key === key) return previous;
      // A refused instance (no scratch worktree) keeps its tools offered: their call says why.
      const enabled = new Set(wanted?.extensions.map((ref) => ref.id) ?? []);
      const hiddenList = hiddenTools(providerIds, enabled);
      input.hideTools?.(conversationId, {
        dispatcherTools: dispatcherTools(),
        hidden: hiddenList,
      });
      const hidden = new Set(hiddenList);
      await previous?.shutdown();
      if (wanted === undefined || wanted.extensions.length === 0) return { ...EMPTY, hidden };
      if (wanted.cwd === undefined) return { ...EMPTY, key, hidden, refused: NO_SCRATCH };
      return await createInstance(
        { cwd: wanted.cwd, extensions: wanted.extensions },
        key,
        threadId,
        hidden,
      );
    } catch (error) {
      log.warn(`extensions for thread ${threadId}: ${errorText(error)}`);
      return EMPTY;
    }
  }

  function forThread(conversationId: ConversationId): Promise<Instance | undefined> {
    if (closed) return Promise.resolve(undefined);
    const threadId = String(conversationId);
    const slot = slots.get(threadId);
    if (slot === undefined) {
      const pending = retiring.get(threadId);
      const current =
        pending === undefined
          ? open(conversationId, undefined)
          : pending.then(() => open(conversationId, undefined));
      const created: Slot = { conversationId, running: true, current };
      slots.set(threadId, created);
      return created.current;
    }
    if (!slot.running) {
      slot.running = true;
      clearTimeout(slot.timer);
      slot.timer = undefined;
      slot.current = slot.current.then((previous) => open(conversationId, previous));
    }
    return slot.current;
  }

  async function retire(threadId: string, slot: Slot): Promise<void> {
    if (slots.get(threadId) !== slot || slot.running) return;
    slots.delete(threadId);
    const done = (async () => (await slot.current)?.shutdown())()
      .catch((error: unknown) =>
        log.warn(`extensions for thread ${threadId}: shutdown failed: ${errorText(error)}`),
      )
      .finally(() => {
        if (retiring.get(threadId) === done) retiring.delete(threadId);
      });
    retiring.set(threadId, done);
    await done;
  }

  function runEnded(threadId: string): void {
    const slot = slots.get(threadId);
    if (slot === undefined || closed) return;
    slot.running = false;
    void slot.current.then((instance) => {
      for (const one of instance?.adapted ?? []) one.endRun(slot.conversationId);
    });
    clearTimeout(slot.timer);
    slot.timer = setTimeout(() => void retire(threadId, slot), idleMs);
    slot.timer.unref();
  }

  async function dispose(): Promise<void> {
    closed = true;
    const all = [...slots.values()];
    slots.clear();
    await Promise.all(retiring.values());
    for (const slot of all) {
      clearTimeout(slot.timer);
      try {
        await (await slot.current)?.shutdown();
      } catch (error) {
        log.warn(`extensions for thread ${String(slot.conversationId)}: ${errorText(error)}`);
      }
    }
    await loader.close();
  }

  async function beforeTool(call: ToolHookCall, api: HookApi, context: Context) {
    const instance = await forThread(api.conversationId);
    if (instance === undefined) return undefined;
    let current = call;
    let changedArguments: JsonObject | undefined;
    for (const registration of toolHooks(instance)) {
      const result = await registration.handlers.beforeTool?.(current, api, context);
      if (result?.block !== undefined || result?.sleep !== undefined) return result;
      if (result?.arguments !== undefined) {
        current = { ...current, arguments: result.arguments };
        changedArguments = result.arguments;
      }
    }
    return changedArguments === undefined ? undefined : { arguments: changedArguments };
  }

  async function afterTool(
    call: ToolHookCall,
    original: ToolExecutionResult,
    api: HookApi,
    context: Context,
  ): Promise<ToolExecutionResult | undefined> {
    const instance = await forThread(api.conversationId);
    if (instance === undefined) return undefined;
    let result = original;
    let changed = false;
    for (const registration of toolHooks(instance)) {
      const next = await registration.handlers.afterTool?.(call, result, api, context);
      if (next !== undefined) {
        result = next;
        changed = true;
      }
    }
    return changed ? result : undefined;
  }

  async function beforeRequest(
    request: { readonly messages: readonly Message[] },
    api: HookApi,
    context: Context,
  ) {
    const instance = await forThread(api.conversationId);
    if (instance === undefined) return undefined;
    const messages = withoutTools(request.messages, instance.hidden);
    let current = messages === request.messages ? request : { messages };
    let changed = current !== request;
    for (const registration of generationHooks(instance)) {
      const next = await registration.handlers.beforeRequest?.(current, api, context);
      if (next !== undefined) {
        current = next;
        changed = true;
      }
    }
    return changed ? current : undefined;
  }

  /** Each enabled extension's section, tagged with its own key. */
  async function renderSection(prompt: PromptInput, context: Context) {
    const instance = await forThread(prompt.conversationId);
    const parts: string[] = [];
    for (const section of instance?.adapted.flatMap((a) => a.sections) ?? []) {
      const text = await section.render(prompt, context);
      if (text === undefined) continue;
      parts.push(section.tag === false ? text : `<${section.key}>\n${text}\n</${section.key}>`);
    }
    return parts.length === 0 ? undefined : parts.join("\n\n");
  }

  /** One dispatching tool per catalog tool name, described from a load that fires nothing. */
  const tools = new Map<string, ToolRegistration>();
  // Names an extension asked for that canopy provides; they never need a restart to appear.
  const droppedNames = new Set<string>();
  // FR-T5: every catalog extension that provides each registered name, duplicates included: a
  // thread that enabled the second provider runs the name from its own instance.
  const providerIds = new Map<string, Set<string>>();
  const dispatcherTools = () => new Set(providerIds.keys());
  for (const ref of catalog) {
    const templates = await loadAdapted({
      loader,
      ref,
      cwd: process.cwd(),
      // Catalog templates only list tools; they never fire session events or run a call.
      sessionId: "canopy-catalog",
      log,
      postSystemEntry: () => undefined,
    });
    let registered = 0;
    for (const template of templates.flatMap((a) => a.tools)) {
      const { name } = template;
      if (reserved.has(name)) {
        log.info(`extension ${ref.id}: tool ${name} not loaded: canopy provides ${name}`);
        droppedNames.add(name);
        continue;
      }
      const ids = providerIds.get(name) ?? new Set<string>();
      providerIds.set(name, ids.add(ref.id));
      if (tools.has(name)) {
        log.warn(`extension ${ref.id}: tool ${name} is already registered by another extension`);
        continue;
      }
      registered += 1;
      tools.set(
        name,
        defineTool({
          name,
          description: template.description,
          parameters: template.parameters,
          replay: "unsafe",
          execute: async (args, api, context) => {
            const instance = await forThread(api.conversationId);
            if (instance?.refused !== undefined) {
              return { output: [{ type: "text", text: instance.refused }], isError: true };
            }
            const own = instance?.tools.get(name);
            if (own === undefined) {
              return {
                output: [
                  {
                    type: "text",
                    text: `Tool ${name} is not available: no extension enabled in this thread provides it.`,
                  },
                ],
                isError: true,
              };
            }
            return own.execute(args, api, context);
          },
        }),
      );
    }
    if (templates.length > 0) log.info(loadedLine({ id: ref.id, tools: registered, templates }));
  }

  const extension = defineExtension({
    name: EXTENSIONS_DISPATCHER,
    tools: [...tools.values()],
    hooks: [
      hook(ToolTask, { beforeTool, afterTool }),
      hook(GenerationTask, {
        beforeRequest,
        afterRun: (_run, api) => {
          runEnded(String(api.conversationId));
          return undefined;
        },
      }),
    ],
    sections: [{ key: EXTENSIONS_DISPATCHER, tag: false, render: renderSection }],
  });

  return {
    extension,
    toolNames: new Set([...tools.keys(), ...droppedNames]),
    forThread,
    runEnded,
    dispose,
  };
}
