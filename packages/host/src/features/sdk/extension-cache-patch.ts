/**
 * pi (1.10.0 and 1.11.0) clears its extension-factory cache whenever a session opens in a different cwd
 * (`useExtensionCacheCwd` in `dist/core/extensions/loader.js`). A host that opens sessions in
 * many worktrees then re-evaluates every extension per session: about 550 ms instead of 135 ms
 * (spikes/sp10.md). The cache is keyed by extension path, so keeping it across cwds is safe for
 * the factory; per-session state lives in what the factory returns.
 *
 * The same two snippets feed the Bun load hook (installed releases) and the `bun patch` of the
 * bundled SDK (`patches/@earendil-works__pi-coding-agent@1.11.0.patch`). Delete both when pi keys
 * the cache by path upstream (slice 49).
 */

/** The path of the module the patch applies to. Match the end: `~/.pi` may be a symlink. */
export const LOADER_PATH = /[/\\]pi-coding-agent[/\\]dist[/\\]core[/\\]extensions[/\\]loader\.js$/;

export const ORIGINAL_SNIPPET = `    if (extensionCacheCwd !== undefined && !pathsEqual(extensionCacheCwd, resolvedCwd)) {
        clearExtensionCache();
    }
`;

export const PATCHED_SNIPPET = `    // pi-canopy: keep the extension cache across cwds (extension-cache patch)
`;

export type PatchOutcome =
  /** The original snippet was found and replaced. */
  | "applied"
  /** The source already carries the patch (the bundled SDK after `bun patch`). */
  | "already-patched"
  /** Neither snippet was found: pi changed this code. Load unpatched (slow, correct). */
  | "not-found";

/** Whitespace-tolerant: a reformatted release still matches, a rewritten one does not. */
const ORIGINAL_PATTERN = new RegExp(
  ORIGINAL_SNIPPET.trim()
    .split(/\s+/)
    .map((token) => token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("\\s*") + "[ \\t]*\\n?",
);

export function patchLoaderSource(source: string): { source: string; outcome: PatchOutcome } {
  if (ORIGINAL_PATTERN.test(source)) {
    return {
      source: source.replace(ORIGINAL_PATTERN, PATCHED_SNIPPET.trimStart()),
      outcome: "applied",
    };
  }
  if (source.includes(PATCHED_SNIPPET.trim())) return { source, outcome: "already-patched" };
  return { source, outcome: "not-found" };
}
