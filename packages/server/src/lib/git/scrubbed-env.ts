/** The environment the server gives git and tool child processes. */

/** Environment variables a child may inherit. Anything else, secrets included, is dropped. */
const PASSTHROUGH_ENV: ReadonlySet<string> = new Set([
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TMPDIR",
  "TZ",
]);

/** Names that look like credentials. Checked even for passthrough names, as a second guard. */
const SECRET_NAME = /TOKEN|KEY|SECRET|PASSW|CREDENTIAL|AUTH|COOKIE|SESSION/i;

/**
 * Values forced on every child: no pager, no prompts, no colour, no optional index writes, and no
 * system or global git config (a user's `core.pager`, `diff.external`, or aliases cannot run).
 */
const FORCED_ENV: Readonly<Record<string, string>> = {
  GIT_PAGER: "cat",
  PAGER: "cat",
  GIT_TERMINAL_PROMPT: "0",
  GIT_OPTIONAL_LOCKS: "0",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  NO_COLOR: "1",
  TERM: "dumb",
};

/** The environment a child process gets: an allowlist of `source` plus `FORCED_ENV`. */
export function scrubbedEnv(
  source: Readonly<Record<string, string | undefined>> = process.env,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) {
    if (value === undefined || !PASSTHROUGH_ENV.has(name) || SECRET_NAME.test(name)) continue;
    env[name] = value;
  }
  return { ...env, ...FORCED_ENV };
}
