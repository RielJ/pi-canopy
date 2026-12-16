/**
 * The build bash tool's command guard (§6.6, FR-26): a pure check that rejects a shell command
 * which would push. It is a text check, so it is one of two layers; `noPushGitEnv` makes git
 * itself fail any push that gets past it.
 *
 * How it reads a command: `shell-quote` tokenizes it (quotes, escapes, `;`, `&&`, `||`, `|`, `&`,
 * `(`, `)`); lines and backtick substitutions are split first. In each simple command, every token
 * whose basename is `git` starts a git invocation wherever it appears, so wrappers (`env`, `sudo`,
 * `xargs`, `timeout`, `nohup`, `command`) do not hide it. Git's global options (`-C x`, `-c k=v`,
 * `--git-dir x`, ...) are skipped to find the subcommand. The script after `sh -c` (and bash, zsh,
 * dash, ksh) and the words after `eval` are checked the same way, up to `MAX_DEPTH` levels.
 *
 * Rejected: `git push`, `git send-pack`, `git subtree push`, `git lfs push`, the dashed
 * `git-push` / `git-send-pack` programs, `git -c alias.<x>=<...push...>`, a `push` word after a
 * command word that is a variable (`$G push`), and any mention of `GIT_CONFIG_COUNT`,
 * `GIT_CONFIG_KEY_n` or `GIT_CONFIG_VALUE_n` (which would undo `noPushGitEnv`).
 *
 * Not caught (`noPushGitEnv` covers the git ones): pushes built at run time (`x=pu; git ${x}sh`,
 * `eval "$(printf ...)"`), git aliases defined in config (`git p` with `alias.p=push`), shell
 * functions and aliases (`f() { git "$@"; }; f push`), scripts and tools that push for you
 * (`./release.sh`, `npm publish`, `make deploy`, `gh pr create`, `gh repo sync`), and programs
 * that run git themselves (`python -c "os.system('git push')"`, `node -e ...`).
 *
 * It errs toward rejecting: `echo git push` and `grep -c "x" ; git push --help` are rejected.
 *
 * The other §11.2 build guardrails use the same reading of git invocations, and ask the user
 * (`ask`) instead of refusing, since each has a legitimate use: `git remote` and `git worktree`
 * (except the read-only `remote -v`, `remote show`, `remote get-url` and `worktree list`),
 * `git branch` with a delete flag (`-d`, `-D`, `--delete`), and, when the caller names the base
 * branch, `checkout`, `switch`, `reset`, `branch`, `update-ref`, `rebase` and `merge` invocations
 * that name it (`main`, `refs/heads/main`, or `main` as `-B main`). Bringing the base into the
 * branch is allowed: `git merge main`, `git rebase main`, and `git checkout main -- <file>`.
 * A push in any part of a command rejects the whole command, even when another part asks.
 *
 * With `nodeBranch` (tree workflow section 5), a build node stays on its branch: `git switch` to
 * another branch, `checkout`/`switch` with a create, detach or orphan flag, `git checkout <base>`,
 * branch deletion and `git worktree` (except `list`) are rejected instead of asked.
 */
import { basename } from "node:path";
import { parse, type ParseEntry } from "shell-quote";

export type CommandCheck =
  | { readonly kind: "allowed" }
  /** Runs only after the user approves it. */
  | { readonly kind: "ask"; readonly reason: string }
  | { readonly kind: "rejected"; readonly reason: string };

const MAX_DEPTH = 8;

const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "mksh", "ash"]);

/** Git global options whose value is the next word. */
const GIT_OPTIONS_WITH_VALUE = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--super-prefix",
  "--config-env",
  "--exec-path",
]);

const PUSHING_SUBCOMMANDS = new Set(["push", "send-pack"]);
/** Subcommands whose own `push` verb pushes: `git subtree push`, `git lfs push`. */
const PUSH_VERB_SUBCOMMANDS = new Set(["subtree", "lfs"]);
const DASHED_PROGRAMS = new Set(["git-push", "git-send-pack"]);

const PUSH_ENV_TAMPER = /GIT_CONFIG_(?:COUNT|KEY_|VALUE_)/;

const ALLOWED: CommandCheck = { kind: "allowed" };

/** What else to guard besides pushes. */
export type BuildCommandRules = {
  /** The root's base branch: commands that would check it out, reset or move it are rejected. */
  readonly baseBranch?: string;
  /**
   * The node's own branch (tree workflow section 5). When set, a node stays on it: switching or
   * checking out another branch, deleting a branch and `git worktree` are rejected instead of
   * asked. Commit, add, stash, reset and diff stay allowed.
   */
  readonly nodeBranch?: string;
};

/** Subcommands that need the user's approval in build runs (§11.2), with their read-only verbs. */
const ASKED_SUBCOMMANDS: ReadonlyMap<string, { reason: string; readOnly: ReadonlySet<string> }> =
  new Map([
    [
      "remote",
      {
        reason: "It changes the repository's remotes",
        readOnly: new Set(["-v", "--verbose", "show", "get-url"]),
      },
    ],
    ["worktree", { reason: "It manages worktrees", readOnly: new Set(["list"]) }],
  ]);

const BRANCH_DELETE_FLAGS = new Set(["-d", "-D", "--delete"]);

/** Subcommands that check out, reset or move the branch they name. */
const BASE_MOVING_SUBCOMMANDS = new Set([
  "checkout",
  "switch",
  "reset",
  "branch",
  "update-ref",
  "rebase",
  "merge",
]);

function rejected(reason: string): CommandCheck {
  return { kind: "rejected", reason: `Pushing is not allowed in build runs: ${reason}` };
}

/** A rejection that is not about pushing: a node leaving its branch or worktree. */
function refused(reason: string, nodeBranch: string): CommandCheck {
  return {
    kind: "rejected",
    reason:
      `${reason} A build node stays on its branch ${nodeBranch} in this worktree; ` +
      "the server lands it when you call finish.",
  };
}

/** Flags that make `checkout`/`switch` create, detach or orphan a branch. */
const LEAVING_FLAGS = /^(-[bBcCd]|--(create|force-create|detach|orphan)(=|$))/;

/**
 * Why `git checkout`/`git switch` with `rest` would leave `own`, or undefined when it does not or
 * cannot tell from the text. `git checkout x` with no `--` may restore a file named `x`, so it
 * passes here; the build guard checks HEAD after each bash call instead.
 */
function leavesBranch(
  subcommand: string,
  rest: readonly string[],
  own: string,
  base: string | undefined,
): string | undefined {
  if (subcommand !== "checkout" && subcommand !== "switch") return undefined;
  if (subcommand === "checkout" && rest.includes("--")) return undefined;
  const leaving = rest.find((word) => LEAVING_FLAGS.test(word) || word === "-");
  if (leaving !== undefined) return `"git ${subcommand} ${leaving}" leaves your branch.`;
  const positional = rest.filter((word) => !word.startsWith("-"));
  const [target] = positional;
  if (target === undefined || namesBranch(target, own)) return undefined;
  if (subcommand === "switch") return `"git switch ${target}" leaves your branch.`;
  if (base !== undefined && positional.length === 1 && namesBranch(target, base)) {
    return `"git checkout ${target}" checks out the base branch.`;
  }
  return undefined;
}

function ask(reason: string): CommandCheck {
  return { kind: "ask", reason };
}

/** True when the invocation only brings `base` into the current branch. */
function bringsBaseIn(subcommand: string, rest: readonly string[], base: string): boolean {
  const positional = rest.filter((word) => !word.startsWith("-"));
  if (subcommand === "merge" || subcommand === "rebase")
    return positional.length === 1 && namesBranch(positional[0] ?? "", base);
  if (subcommand === "checkout") {
    const separator = rest.indexOf("--");
    return separator > 0 && separator < rest.length - 1;
  }
  return false;
}

/** True when `word` names `base`: `main`, `refs/heads/main`, or a short option glued to it. */
function namesBranch(word: string, base: string): boolean {
  if (word === base || word === `refs/heads/${base}`) return true;
  return /^-[bBcC]$/.test(word.slice(0, 2)) && word.slice(2) === base;
}

/** Keep variables as written (`$G`), instead of shell-quote's default of expanding them to "". */
function keepVariable(name: string): string {
  return `$${name}`;
}

/** The words of one simple command; operators end it, a comment ends the line. */
function simpleCommands(entries: readonly ParseEntry[]): string[][] {
  const commands: string[][] = [[]];
  for (const entry of entries) {
    if (typeof entry === "string") {
      commands.at(-1)?.push(entry);
    } else if ("comment" in entry) {
      break;
    } else if (entry.op === "glob") {
      commands.at(-1)?.push(entry.pattern);
    } else {
      commands.push([]);
    }
  }
  return commands.filter((words) => words.length > 0);
}

function programName(word: string): string {
  return basename(word).replace(/\.exe$/i, "");
}

/** Check the git invocation whose arguments are `args` (the words after `git`). */
function checkGitArgs(args: readonly string[], rules: BuildCommandRules): CommandCheck {
  let index = 0;
  while (index < args.length) {
    const word = args[index] ?? "";
    if (!word.startsWith("-")) break;
    if (word === "-c" || word.startsWith("-c")) {
      const pair = word === "-c" ? (args[index + 1] ?? "") : word.slice(2);
      if (/^alias\./i.test(pair) && /push|send-pack/.test(pair))
        return rejected(`"git -c ${pair}" defines a pushing alias.`);
    }
    index += GIT_OPTIONS_WITH_VALUE.has(word) ? 2 : 1;
  }
  const subcommand = args[index];
  if (subcommand === undefined) return ALLOWED;
  if (PUSHING_SUBCOMMANDS.has(subcommand)) return rejected(`"git ${subcommand}".`);
  const rest = args.slice(index + 1);
  if (PUSH_VERB_SUBCOMMANDS.has(subcommand) && rest.includes("push"))
    return rejected(`"git ${subcommand} push".`);
  const own = rules.nodeBranch;
  const asked = ASKED_SUBCOMMANDS.get(subcommand);
  if (asked !== undefined) {
    const verb = rest[0];
    if (verb === undefined || asked.readOnly.has(verb)) return ALLOWED;
    if (own !== undefined && subcommand === "worktree")
      return refused(`"git worktree ${verb}" manages worktrees.`, own);
    return ask(`${asked.reason}: "git ${subcommand} ${verb}".`);
  }
  if (subcommand === "branch" && rest.some((word) => BRANCH_DELETE_FLAGS.has(word))) {
    return own === undefined
      ? ask('It deletes a branch: "git branch -d/-D".')
      : refused('"git branch -d/-D" deletes a branch.', own);
  }
  const base = rules.baseBranch;
  if (own !== undefined) {
    const leaving = leavesBranch(subcommand, rest, own, base);
    if (leaving !== undefined) return refused(leaving, own);
  }
  if (
    base !== undefined &&
    BASE_MOVING_SUBCOMMANDS.has(subcommand) &&
    rest.some((word) => namesBranch(word, base)) &&
    !bringsBaseIn(subcommand, rest, base)
  )
    return ask(
      `Build runs work on their own branch, and "git ${subcommand}" names the base branch "${base}".`,
    );
  return ALLOWED;
}

/** The script a shell runs with `-c` (any short-option cluster containing `c`, like `-lc`). */
function shellScript(args: readonly string[]): string | undefined {
  for (let index = 0; index < args.length; index += 1) {
    const word = args[index] ?? "";
    if (!word.startsWith("-") || word.startsWith("--")) return undefined;
    if (word.slice(1).includes("c")) return args[index + 1];
  }
  return undefined;
}

/** A rejection beats an ask, and an ask beats allowed; the first of each kind is kept. */
function worse(current: CommandCheck, next: CommandCheck): CommandCheck {
  if (current.kind === "rejected" || next.kind === "allowed") return current;
  if (next.kind === "rejected" || current.kind === "allowed") return next;
  return current;
}

function checkWords(
  words: readonly string[],
  depth: number,
  rules: BuildCommandRules,
): CommandCheck {
  if ((words[0] ?? "").startsWith("$") && words.includes("push"))
    return rejected(`"${words.join(" ")}" may run git push through a variable.`);
  let verdict = ALLOWED;
  for (let index = 0; index < words.length; index += 1) {
    const name = programName(words[index] ?? "");
    const rest = words.slice(index + 1);
    if (DASHED_PROGRAMS.has(name)) return rejected(`"${name}".`);
    if (name === "git") {
      verdict = worse(verdict, checkGitArgs(rest, rules));
    } else if (SHELLS.has(name)) {
      const script = shellScript(rest);
      if (script !== undefined) verdict = worse(verdict, checkScript(script, depth + 1, rules));
    } else if (name === "eval") {
      verdict = worse(verdict, checkScript(rest.join(" "), depth + 1, rules));
    }
    if (verdict.kind === "rejected") return verdict;
  }
  return verdict;
}

function checkScript(script: string, depth: number, rules: BuildCommandRules): CommandCheck {
  if (depth > MAX_DEPTH) return rejected("the command nests shells too deeply to check.");
  if (PUSH_ENV_TAMPER.test(script))
    return rejected(
      "the command changes GIT_CONFIG_COUNT / GIT_CONFIG_KEY_n / GIT_CONFIG_VALUE_n.",
    );
  // shell-quote reads a newline as a space and a backtick as a word character, so split on both
  // first. A quoted newline or backtick splits too, which can only add rejections.
  let verdict = ALLOWED;
  for (const line of script.split(/[\n\r`]/)) {
    for (const words of simpleCommands(parse(line, keepVariable))) {
      verdict = worse(verdict, checkWords(words, depth, rules));
      if (verdict.kind === "rejected") return verdict;
    }
  }
  return verdict;
}

/**
 * Reject a bash command that would push, or ask about one that breaks another §11.2 guardrail (see
 * the module comment for what it cannot see).
 */
export function checkBuildCommand(command: string, rules: BuildCommandRules = {}): CommandCheck {
  return checkScript(command, 0, rules);
}
