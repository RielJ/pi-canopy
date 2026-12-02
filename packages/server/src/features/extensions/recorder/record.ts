import { mkdtempSync } from "node:fs";
import { stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverAndLoadExtensions, type Extension } from "@earendil-works/pi-coding-agent";
import type { ExtensionLevel } from "@pi-canopy/shared/extensions/extension-view";
import { bindRuntimeActions } from "./runtime-actions";

/** Events the adapter maps onto pi-durable (FR-E5). */
export const MAPPED_EVENTS: ReadonlySet<string> = new Set([
  "before_agent_start",
  "context",
  "tool_call",
  "tool_result",
  "session_start",
  "session_shutdown",
  "session_before_compact",
  "before_provider_request",
  "message_end",
  "agent_end",
]);

/** What one recording run saw (FR-E3). */
export interface ExtensionRecording {
  readonly level: Exclude<ExtensionLevel, "unknown">;
  /** Names of the tools the factory registered. */
  readonly tools: readonly string[];
  /** Mapped events the factory subscribed to. */
  readonly events: readonly string[];
  /** Skipped API calls (FR-E6), e.g. `registerCommand(deploy)`, `on(turn_end)`. */
  readonly skipped: readonly string[];
  /** Why the level is `unsupported`, when the factory threw. */
  readonly error?: string;
}

let emptyDir: string | undefined;

/**
 * pi's exported loader also scans `<cwd>/.pi/extensions` and `<agentDir>/extensions`. Point both
 * at an empty folder so only the requested path loads.
 */
function isolatedDir(): string {
  emptyDir ??= mkdtempSync(join(tmpdir(), "canopy-ext-"));
  return emptyDir;
}

/**
 * Loads the extension at `path` with pi's own jiti loader (FR-E4) and runs its factory. The
 * returned `Extension`s hold what the factory registered; nothing is fired. One load per call.
 * Their `pi.*` actions are bound to canopy's (`runtime-actions.ts`), so handlers may call them.
 */
export async function loadExtensionAt(
  path: string,
): Promise<{ extensions: Extension[]; error?: string }> {
  const dir = isolatedDir();
  const result = await discoverAndLoadExtensions([path], dir, dir);
  const error = result.errors.map((e) => e.error).join("; ");
  if (result.extensions.length === 0) {
    return { extensions: [], error: error === "" ? `no extension found at ${path}` : error };
  }
  if (error !== "") return { extensions: [], error };
  bindRuntimeActions(result.runtime, result.extensions);
  return { extensions: result.extensions };
}

/** Classifies what a factory registered (FR-E3). */
export function classify(extensions: readonly Extension[]): Omit<ExtensionRecording, "error"> {
  const tools: string[] = [];
  const events: string[] = [];
  const skipped: string[] = [];
  for (const ext of extensions) {
    tools.push(...ext.tools.keys());
    for (const event of ext.handlers.keys()) {
      if (MAPPED_EVENTS.has(event)) events.push(event);
      else skipped.push(`on(${event})`);
    }
    for (const name of ext.commands.keys()) skipped.push(`registerCommand(${name})`);
    for (const key of ext.shortcuts.keys()) skipped.push(`registerShortcut(${key})`);
    for (const type of ext.messageRenderers.keys())
      skipped.push(`registerMessageRenderer(${type})`);
    for (const name of ext.flags.keys()) skipped.push(`registerFlag(${name})`);
  }
  if (tools.length === 0 && events.length === 0) {
    return { level: "unsupported", tools, events, skipped };
  }
  return { level: skipped.length > 0 ? "partial" : "supported", tools, events, skipped };
}

const cache = new Map<string, { key: string; recording: ExtensionRecording }>();

/**
 * Runs the recorder for `path`, cached by path, mtime, and size: a changed file records again
 * (FR-E3). A throwing factory is `unsupported` with its error.
 */
export async function recordExtension(path: string): Promise<ExtensionRecording> {
  const info = await stat(path);
  const key = `${info.mtimeMs}:${info.size}`;
  const hit = cache.get(path);
  if (hit?.key === key) return hit.recording;
  const loaded = await loadExtensionAt(path);
  const recording: ExtensionRecording =
    loaded.error === undefined
      ? classify(loaded.extensions)
      : { level: "unsupported", tools: [], events: [], skipped: [], error: loaded.error };
  cache.set(path, { key, recording });
  return recording;
}
