/**
 * The model and thinking level pi itself would pick for a new session in a folder, read from the
 * user's settings as they are now.
 *
 * pi does not export its pick (`findInitialModel`), so this opens an in-memory session without
 * extensions or tools, reads what pi chose, and drops it. Nothing is written or sent.
 */
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { loadSessionSettings } from "./deny-list-loader";
import type { SessionFactoryOptions } from "./open-session";

type PiModel = NonNullable<AgentSession["model"]>;

/** With `model`, the thinking level is the default for that model. */
export async function defaultSettings(
  factory: Pick<SessionFactoryOptions, "sdk" | "agentDir" | "modelRuntime" | "settingsOverrides">,
  request: { cwd: string; model?: PiModel },
): Promise<Pick<AgentSession, "model" | "thinkingLevel">> {
  const { sdk, agentDir, modelRuntime } = factory;
  const { cwd, model } = request;
  const { settingsManager } = await loadSessionSettings({
    sdk,
    agentDir,
    cwd,
    deny: [],
    overrides: factory.settingsOverrides,
  });
  const resourceLoader = new sdk.DefaultResourceLoader({
    cwd,
    agentDir,
    settingsManager,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
  });
  const { session } = await sdk.createAgentSession({
    cwd,
    agentDir,
    modelRuntime,
    settingsManager,
    resourceLoader,
    sessionManager: sdk.SessionManager.inMemory(cwd),
    noTools: "all",
    ...(model ? { model } : {}),
  });
  const picked = { model: session.model, thinkingLevel: session.thinkingLevel };
  session.dispose();
  return picked;
}
