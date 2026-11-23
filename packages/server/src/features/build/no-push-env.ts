/**
 * The git-level push block for the build bash tool: environment variables that make every
 * `git push` fail, whatever command text produced it (an alias, a script, a variable). It
 * changes no repository's config. It works through git's `GIT_CONFIG_COUNT` /
 * `GIT_CONFIG_KEY_<n>` / `GIT_CONFIG_VALUE_<n>`, which add config entries for one process tree:
 *
 * - `url.<BLOCKED>.pushInsteadOf = ""`: the empty prefix matches every URL, so git rewrites each
 *   push URL to `<BLOCKED><url>`, which is no repository. Fetches are not rewritten.
 * - `pushInsteadOf` does not apply to a remote's explicit `pushurl`, so for each named remote,
 *   `remote.<name>.pushurl = ""` clears its push URLs and `remote.<name>.pushurl = <BLOCKED>`
 *   sets the only one. Pass the remotes from `listRemotes` at run start.
 *
 * Gaps (the command guard `checkBuildCommand` covers the first three in text):
 * - The command clears or overrides the variables (`GIT_CONFIG_COUNT=0 git push`, `env -u`).
 * - `git send-pack` takes a URL directly and skips `pushInsteadOf`.
 * - A remote with a `pushurl` set during the run (`git config remote.x.pushurl ...`) is not in
 *   the list.
 * - A program that pushes without the git binary (an HTTP client, `gh` API calls).
 */
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import { describeFailure, runGit } from "./git";

/**
 * A push URL prefix that is never a repository: a path under `/dev/null`, which is a file.
 * The name shows up in git's error message.
 */
export const BLOCKED_PUSH_URL = "/dev/null/pi-canopy-push-blocked/";

/**
 * The environment entries that block pushes. They replace any `GIT_CONFIG_COUNT`,
 * `GIT_CONFIG_KEY_<n>` and `GIT_CONFIG_VALUE_<n>` already in the environment, so spread them
 * last.
 */
export function noPushGitEnv(input: {
  readonly remotes: readonly string[];
}): Record<string, string> {
  const entries: [string, string][] = [[`url.${BLOCKED_PUSH_URL}.pushInsteadOf`, ""]];
  for (const remote of input.remotes) {
    entries.push([`remote.${remote}.pushurl`, ""], [`remote.${remote}.pushurl`, BLOCKED_PUSH_URL]);
  }
  const env: Record<string, string> = { GIT_CONFIG_COUNT: String(entries.length) };
  entries.forEach(([key, value], index) => {
    env[`GIT_CONFIG_KEY_${index}`] = key;
    env[`GIT_CONFIG_VALUE_${index}`] = value;
  });
  return env;
}

export type ListRemotesResult =
  | { readonly kind: "ok"; readonly remotes: readonly string[] }
  | { readonly kind: "failed"; readonly message: string };

/** The repository's remote names (`git remote`), for `noPushGitEnv`. */
export async function listRemotes(input: {
  readonly repoPath: string;
  readonly context?: Context;
}): Promise<ListRemotesResult> {
  const args = ["remote"];
  const result = await runGit({
    cwd: input.repoPath,
    args,
    context: input.context ?? BACKGROUND_CONTEXT,
  });
  if (result.kind !== "ok") return { kind: "failed", message: describeFailure(args, result) };
  return { kind: "ok", remotes: result.stdout.split("\n").filter((name) => name !== "") };
}
