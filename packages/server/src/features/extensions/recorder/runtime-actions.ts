/**
 * pi's loader returns a runtime whose action methods (`pi.getAllTools()`, `pi.setActiveTools()`,
 * `pi.appendEntry()`, …) throw "Extension runtime not initialized" until pi's own session binds
 * them. Canopy never creates a pi session, so without this every handler that calls one throws
 * and the adapter disables the extension (agent-browser's `session_start` does).
 *
 * Each action gets a canopy meaning, scoped to the extensions of one load:
 * - Tools: what those extensions registered. `setActiveTools` is remembered, so a later
 *   `getActiveTools` reads it back; canopy decides which tools a run sends.
 * - Session name and thinking level: kept in memory for the instance.
 * - Messages, entries, labels, model changes: canopy has no pi session to write them to. They
 *   do nothing, and `setModel` reports `false`.
 */
import type {
  Extension,
  ExtensionActions,
  ExtensionRuntime,
  ToolInfo,
} from "@earendil-works/pi-coding-agent";

type ThinkingLevel = ReturnType<ExtensionActions["getThinkingLevel"]>;

function toolInfos(extensions: readonly Extension[]): ToolInfo[] {
  return extensions.flatMap((extension) =>
    [...extension.tools.values()].map(({ definition, sourceInfo }) => ({
      name: definition.name,
      description: definition.description,
      parameters: definition.parameters,
      promptGuidelines: definition.promptGuidelines,
      reachesTools: definition.reachesTools,
      exposure: definition.exposure ?? "direct",
      namespace: definition.namespace,
      annotations: definition.annotations,
      sourceInfo,
    })),
  );
}

/** Replaces the throwing action stubs of `runtime` with canopy's actions for `extensions`. */
export function bindRuntimeActions(
  runtime: ExtensionRuntime,
  extensions: readonly Extension[],
): void {
  let sessionName: string | undefined;
  let thinkingLevel: ThinkingLevel = "medium";
  let active: string[] | undefined;
  const allNames = (): string[] => toolInfos(extensions).map((tool) => tool.name);

  const actions: ExtensionActions = {
    sendMessage: () => {},
    sendUserMessage: () => {},
    appendEntry: () => {},
    setSessionName: (name) => {
      sessionName = name;
    },
    getSessionName: () => sessionName,
    setLabel: () => {},
    getActiveTools: () => [...(active ?? allNames())],
    getAllTools: () => toolInfos(extensions),
    getSettings: () => ({}),
    setActiveTools: (names) => {
      active = [...names];
    },
    refreshTools: () => {},
    getCommands: () => [],
    setModel: () => Promise.resolve(false),
    getThinkingLevel: () => thinkingLevel,
    setThinkingLevel: (level) => {
      thinkingLevel = level;
    },
  };
  Object.assign(runtime, actions);
}
