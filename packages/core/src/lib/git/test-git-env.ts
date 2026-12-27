/**
 * The environment test fixtures give their own git commands. Tests must not depend on where they
 * run: a build thread's shell sets `GIT_CONFIG_COUNT` / `GIT_CONFIG_KEY_n` / `GIT_CONFIG_VALUE_n`
 * to block every push, and a git hook sets `GIT_DIR` and `GIT_INDEX_FILE`. Inherited, those make a
 * fixture's push fail or point its commands at another repository.
 */

/** `source` without any `GIT_*` variable. */
export function withoutGitVars(
  source: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) {
    if (value === undefined || name.startsWith("GIT_")) continue;
    env[name] = value;
  }
  return env;
}

/**
 * The host environment minus every `GIT_*` variable, with no system or global git config and a
 * fixed identity. Spread it first and add any extra variables after it.
 */
export const TEST_GIT_ENV: Readonly<Record<string, string>> = {
  ...withoutGitVars(process.env),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  // Git reads `~/.config/git/ignore` even with no global config, and it can ignore `.pi/`.
  XDG_CONFIG_HOME: "/dev/null",
  GIT_AUTHOR_NAME: "test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "test",
  GIT_COMMITTER_EMAIL: "test@example.com",
};
