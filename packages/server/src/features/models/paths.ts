import { homedir } from "node:os";
import { join } from "node:path";

/** Files the models feature reads. Every path is injectable so tests never touch the real home directory. */
export type ModelsPaths = {
  /** pi CLI credentials, shared with the pi CLI. */
  readonly authJson: string;
  /** pi CLI model overrides (`providers[p].modelOverrides[id]`). */
  readonly modelsJson: string;
  /** pi CLI settings (`compaction`, `defaultProvider`, `defaultModel`). */
  readonly settingsJson: string;
  /** pi-canopy config; its values win over the pi CLI files. */
  readonly canopyConfigJson: string;
};

/**
 * The pi CLI's agent directory: `$PI_CODING_AGENT_DIR` when set (a leading `~` is expanded), else `~/.pi/agent`.
 * Mirrors `getAgentDir()` in pi-coding-agent 1.6.0 `dist/config.js:510-516`.
 */
export function resolveAgentDir({ home, env }: { home: string; env: NodeJS.ProcessEnv }): string {
  const fromEnv = env["PI_CODING_AGENT_DIR"];
  if (fromEnv !== undefined && fromEnv !== "") {
    if (fromEnv === "~") return home;
    if (fromEnv.startsWith("~/")) return join(home, fromEnv.slice(2));
    return fromEnv;
  }
  return join(home, ".pi", "agent");
}

export function defaultModelsPaths({
  home = homedir(),
  env = process.env,
}: { home?: string; env?: NodeJS.ProcessEnv } = {}): ModelsPaths {
  const agentDir = resolveAgentDir({ home, env });
  return {
    authJson: join(agentDir, "auth.json"),
    modelsJson: join(agentDir, "models.json"),
    settingsJson: join(agentDir, "settings.json"),
    canopyConfigJson: join(home, ".config", "pi-canopy", "config.json"),
  };
}
