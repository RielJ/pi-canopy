/**
 * Config overrides for every git process the discuss tools start (spec §8, task #17).
 *
 * `exec.ts` already drops the system and global config (`GIT_CONFIG_NOSYSTEM`,
 * `GIT_CONFIG_GLOBAL=/dev/null`). The repository's own `.git/config` still applies, and several of
 * its keys make even a read-only subcommand run a program. `git -c` has the highest precedence
 * (git-config(1) "CONFIGURATION FILE"), so these overrides beat the repository's values:
 *
 * - `core.fsmonitor=false`: a hook path here runs on every index refresh (`status`, `diff`, `ls-files`).
 * - `core.hooksPath=/dev/null`: disables all hooks, e.g. `post-checkout` on `git worktree add`
 *   (the documented way, git-config(1) `core.hooksPath`).
 * - `core.pager=cat`: no pager program (also forced through `GIT_PAGER`).
 * - `core.attributesFile=/dev/null` and `attr.tree=<empty tree>`: read no `.gitattributes`, so no
 *   `diff=`/`filter=` driver (`diff.<driver>.textconv|command`, `filter.<driver>.clean|smudge`)
 *   is selected by attributes from the worktree or the user's attributes file. `attr.tree` falls
 *   back to the empty tree when the value does not resolve (sha256 repos included).
 * - `log.showSignature=false` and every `gpg.*program=false`: no signature program runs, even
 *   when the model passes `--show-signature` or a `%G?` format.
 *
 * `diff.external` cannot be cleared with `-c diff.external=`: git 2.54 then tries to run "" and
 * fails. `log`, `show` and `diff` get `--no-ext-diff` and `--no-textconv` right after the
 * subcommand instead, and the argv policy rejects `--ext-diff` and `--textconv` from the model.
 *
 * Not covered: a `filter.<driver>.clean` selected by `$GIT_DIR/info/attributes` and defined in
 * `.git/config` can still run when `status` or `diff` re-reads a modified file. Both files belong
 * to the user's own clone, and no allowed command writes either. Clearing it would need one
 * override per driver name, read from the config first.
 */

/** The SHA-1 empty tree. On a sha256 repo it does not resolve, and git uses the empty tree anyway. */
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

export const GIT_SAFE_CONFIG: readonly string[] = [
  "core.fsmonitor=false",
  "core.hooksPath=/dev/null",
  "core.pager=cat",
  "core.attributesFile=/dev/null",
  `attr.tree=${EMPTY_TREE}`,
  "log.showSignature=false",
  "gpg.program=false",
  "gpg.openpgp.program=false",
  "gpg.x509.program=false",
  "gpg.ssh.program=false",
];

/** `-c key=value` pairs to put between `git` and the subcommand. */
export const GIT_SAFE_FLAGS: readonly string[] = GIT_SAFE_CONFIG.flatMap((pair) => ["-c", pair]);

/** Options injected right after these subcommands: no external diff program, no textconv filter. */
const AFTER_SUBCOMMAND: Readonly<Record<string, readonly string[]>> = {
  log: ["--no-ext-diff", "--no-textconv"],
  show: ["--no-ext-diff", "--no-textconv"],
  diff: ["--no-ext-diff", "--no-textconv"],
  blame: ["--no-textconv"],
};

/**
 * The argv to execute for `git <subcommand> …args`: the safe `-c` flags before the subcommand,
 * and the subcommand's safety options right after it, ahead of anything the caller passed.
 */
export function safeGitArgv(
  subcommand: string,
  args: readonly string[],
): readonly [string, ...string[]] {
  return ["git", ...GIT_SAFE_FLAGS, subcommand, ...(AFTER_SUBCOMMAND[subcommand] ?? []), ...args];
}
