/**
 * The environment a host runs pi in (option1-rewrite.md, "Processes"). Runs before the SDK or any
 * extension loads, because both read the environment when they load.
 *
 * - `TMUX`, `TMUX_PANE`: extensions that open tmux panes fall back to headless mode.
 * - `PI_SUBAGENT_*`: an inherited `PI_SUBAGENT_DEPTH>0` makes superpowers' `plan_multi` block
 *   instead of running in the background (SP16).
 * - `PI_SESSION_*`, `PI_TEST_*`, `PI_CODING_AGENT`: describe the pi process that started canopy,
 *   not this host's sessions. `PI_CODING_AGENT_DIR` stays: it picks the user's config.
 */
const REMOVED_EXACT = new Set(["TMUX", "TMUX_PANE", "PI_CODING_AGENT"]);
const REMOVED_PREFIXES = ["PI_SUBAGENT_", "PI_SESSION_", "PI_TEST_"] as const;

const ADDED = { PI_PEERS_DISABLE: "1", PI_CANOPY_HOST: "1" } as const;

/** Edits `env` in place and returns the names it removed. */
export function sanitizeHostEnv(env: NodeJS.ProcessEnv): string[] {
  const removed = Object.keys(env).filter(
    (name) => REMOVED_EXACT.has(name) || REMOVED_PREFIXES.some((prefix) => name.startsWith(prefix)),
  );
  for (const name of removed) delete env[name];
  Object.assign(env, ADDED);
  return removed.toSorted();
}
