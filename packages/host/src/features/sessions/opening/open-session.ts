/**
 * Builds one pi `AgentSession` on the user's config (spikes/sp6.md, sp11.md): settings minus the
 * deny list, skills by their mode, the shared model runtime, extensions loaded one session at a time, then the model
 * and thinking level the server asked for.
 */
import type {
  ExtensionUIContext,
  AgentSession,
  InlineExtension,
  ModelRuntime,
  ResourceLoader,
  SessionManager,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import {
  HOST_ERROR,
  type ModelRef,
  type SkillModes,
  type ThinkingLevel,
} from "@/features/protocol/messages";
import { ProtocolError } from "@/features/protocol/connection";
import type { Sdk } from "@/features/sdk/load-sdk";
import type { DenyEntry } from "@/features/protocol/deny-defaults";
import { capSessionModel } from "./context-cap";
import { type DeniedExtension, loadSessionSettings } from "./deny-list-loader";
import { applySkillModes } from "./skill-modes";

export interface SessionFactoryOptions {
  sdk: Sdk;
  agentDir: string;
  modelRuntime: ModelRuntime;
  /** Inline extensions every session loads after the user's (tests: the scripted provider). */
  extensionFactories: readonly InlineExtension[];
  /** Merged over the user's global settings for every session. */
  settingsOverrides?: Record<string, unknown>;
}

export interface OpenedSession {
  session: AgentSession;
  sessionManager: SessionManager;
  denied: DeniedExtension[];
  warnings: string[];
  /** When its extensions began to load, in ms. */
  loadedAt: number;
}

/**
 * Runs extension loads one at a time. Two loads in different cwds at once still miss pi's
 * extension cache even with canopy's patch, because the cache token carries the cwd
 * (.pi/plans/upstream/pi-extension-cache-pr.md).
 */
export class LoadQueue {
  private tail: Promise<unknown> = Promise.resolve();

  run<T>(task: () => Promise<T>): Promise<T> {
    const result = this.tail.then(task, task);
    this.tail = result.catch(() => undefined);
    return result;
  }
}

/**
 * Loads the extensions a session in `cwd` gets, minus the denied ones, and registers the providers
 * they add on the factory's model runtime.
 */
export async function loadExtensions(
  factory: SessionFactoryOptions & { loads: LoadQueue },
  request: {
    cwd: string;
    deny: readonly DenyEntry[];
    skills?: SkillModes;
    extensions?: readonly InlineExtension[];
  },
) {
  const { sdk, agentDir, modelRuntime } = factory;
  const { cwd, skills } = request;
  const { settingsManager, denied } = await loadSessionSettings({
    sdk,
    agentDir,
    cwd,
    deny: request.deny,
    overrides: factory.settingsOverrides,
  });
  const resourceLoader = new sdk.DefaultResourceLoader({
    cwd,
    agentDir,
    settingsManager,
    extensionFactories: [...factory.extensionFactories, ...(request.extensions ?? [])],
    ...(skills
      ? {
          skillsOverride: (found) => ({ ...found, skills: applySkillModes(found.skills, skills) }),
        }
      : {}),
  });
  let loadedAt = 0;
  await factory.loads.run(() => {
    loadedAt = Date.now();
    return resourceLoader.reload();
  });
  const extensions = resourceLoader.getExtensions();
  const warnings = extensions.errors.map((error) => `${error.path}: ${error.error}`);
  // pi's CLI registers extension providers before it picks the session's model
  // (`createAgentSessionServices`), so a settings default on an extension's provider resolves.
  // Without this, that model is found only at bindExtensions, after the pick, with no auth.
  warnings.push(...registerPendingProviders(modelRuntime, extensions.runtime));
  return { settingsManager, resourceLoader, denied, warnings, loadedAt };
}

export async function createPiSession(
  factory: SessionFactoryOptions & { loads: LoadQueue },
  request: {
    cwd: string;
    sessionManager: SessionManager;
    deny: readonly DenyEntry[];
    /** Absent: every skill as pi loads it. */
    skills?: SkillModes;
    model?: ModelRef;
    thinking?: ThinkingLevel;
    activeTools?: string[];
    /** The session's `ctx.ui`; without one, `ctx.hasUI` is false. */
    uiContext?: ExtensionUIContext;
    /** Loaded after the user's extensions and the factory's (a node's `canopy-node`). */
    extensions?: readonly InlineExtension[];
    /** Tools pi registers next to its own (a node's canopy proxy tools). */
    customTools?: ToolDefinition[];
  },
): Promise<OpenedSession> {
  const { sdk, agentDir, modelRuntime } = factory;
  const { cwd, sessionManager } = request;
  const { settingsManager, resourceLoader, denied, warnings, loadedAt } = await loadExtensions(
    factory,
    request,
  );

  const { session } = await sdk.createAgentSession({
    cwd,
    agentDir,
    modelRuntime,
    settingsManager,
    resourceLoader,
    sessionManager,
    ...(request.customTools ? { customTools: request.customTools } : {}),
    ...(request.activeTools ? { tools: request.activeTools } : {}),
  });
  capSessionModel(session);
  try {
    await session.bindExtensions(
      request.uiContext === undefined ? {} : { uiContext: request.uiContext, mode: "rpc" },
    );
    // Providers from extensions register during bindExtensions, so look the model up after it.
    if (request.model) {
      const model = modelRuntime.getModel(request.model.provider, request.model.modelId);
      if (!model) {
        throw new ProtocolError(
          HOST_ERROR.unknownModel,
          `unknownModel: ${request.model.provider}/${request.model.modelId}`,
        );
      }
      await session.setModel(model);
    }
    if (request.thinking) session.setThinkingLevel(request.thinking);
  } catch (error) {
    await disposePiSession(session);
    throw error;
  }
  return { session, sessionManager, denied, warnings, loadedAt };
}

type ExtensionRuntime = ReturnType<ResourceLoader["getExtensions"]>["runtime"];

/** Registers the providers and models extensions queued while loading; returns the failures. */
function registerPendingProviders(modelRuntime: ModelRuntime, runtime: ExtensionRuntime): string[] {
  const failures: string[] = [];
  const attempt = (extensionPath: string, register: () => void) => {
    try {
      register();
    } catch (error) {
      failures.push(`${extensionPath}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  for (const { name, config, extensionPath } of runtime.pendingProviderRegistrations) {
    attempt(extensionPath, () => modelRuntime.registerProvider(name, config));
  }
  runtime.pendingProviderRegistrations = [];
  for (const { provider, extensionPath } of runtime.pendingNativeProviderRegistrations) {
    attempt(extensionPath, () => modelRuntime.registerNativeProvider(provider));
  }
  runtime.pendingNativeProviderRegistrations = [];
  for (const { definition, extensionPath } of runtime.pendingVirtualModelRegistrations) {
    attempt(extensionPath, () => modelRuntime.registerVirtualModel(definition));
  }
  runtime.pendingVirtualModelRegistrations = [];
  return failures;
}

/**
 * Stops a session the way pi's own runtime does (`agent-session-runtime.js` `dispose`): abort,
 * `session_shutdown` so extension services stop, then dispose. `session.dispose()` alone skips
 * the shutdown event (SP4).
 */
export async function disposePiSession(session: AgentSession): Promise<void> {
  await session.abort();
  const runner = session.extensionRunner;
  if (runner.hasHandlers("session_shutdown")) {
    await runner.emit({ type: "session_shutdown", reason: "quit" });
  }
  session.dispose();
}
