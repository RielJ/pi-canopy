/**
 * The `run` tool's argv allowlist (spec §8, §12.2). A command is allowed when it is:
 *
 * - a configured command (the root's `test` / `typecheck` argv), exactly, or with appended args
 *   when the config says so;
 * - `git <read subcommand> …` with no option before the subcommand and no option that writes a
 *   file, runs a program, or reads outside the repo;
 * - `rg …` with no option that runs a program, follows symlinks, or reads a file of patterns.
 *
 * argv goes to `execFile`-style spawn with no shell, so metacharacters (`;`, `|`, `$(…)`) reach the
 * program as literal arguments. This check is the gate; `run-tool.ts` adds a real-path check for
 * arguments that name existing files.
 *
 * `rg` alone may name outside paths (`/…`, `~/…`): they come back in `outside` for `run-tool.ts` to
 * check against the deny-list and the thread's grants. git and configured commands refuse them.
 *
 * Generic argv parsers (yargs-parser, minimist) are not used: they do not know which git or rg
 * options take values or that git accepts abbreviated long options, so they would classify tokens
 * wrongly. The checks below are conservative instead: they match option prefixes and every letter
 * of a short-option cluster, and may reject an unusual but harmless spelling.
 */
import { posix } from "node:path";
import { safeGitArgv } from "./git-safety";
import { isOutsidePath } from "./outside-paths";

export type ConfiguredCommand = {
  /** Shown to the model, e.g. "test". */
  readonly name: string;
  readonly argv: readonly [string, ...string[]];
  /**
   * `append`: the model may add arguments after `argv` (e.g. one test file), options included.
   * `paths`: only plain arguments, no options, so a saved command never gains a flag.
   */
  readonly extraArgs: "none" | "append" | "paths";
};

export type RunAllowlist = {
  readonly commands: readonly ConfiguredCommand[];
};

/**
 * `allowlist` plus the commands the user saved for the project ("Always allow" on an approval
 * card). Each matches its argv and takes plain arguments after it, never options.
 */
export function withSavedCommands(
  allowlist: RunAllowlist,
  saved: readonly (readonly string[])[],
): RunAllowlist {
  const extra: ConfiguredCommand[] = [];
  for (const argv of saved) {
    const [program, ...rest] = argv;
    if (program !== undefined)
      extra.push({ name: "saved", argv: [program, ...rest], extraArgs: "paths" });
  }
  return extra.length === 0 ? allowlist : { commands: [...allowlist.commands, ...extra] };
}

export type ArgvDecision =
  | {
      readonly ok: true;
      readonly argv: readonly [string, ...string[]];
      /**
       * What to execute: `argv`, except that git gets the server's safety flags (`git-safety.ts`)
       * before and right after its subcommand.
       */
      readonly exec: readonly [string, ...string[]];
      /** Arguments that may name a path; `run` checks the existing ones resolve inside the worktree. */
      readonly pathArgs: readonly string[];
      /** `rg` only: outside-path arguments, by index in `exec`. Empty for other commands. */
      readonly outside: OutsideArgs;
    }
  | {
      readonly ok: false;
      readonly reason: string;
      /**
       * `hard`: never runs (an empty argv or a NUL byte). Otherwise the user may approve the call,
       * and `run` executes the argv as given.
       */
      readonly hard?: true;
    };

export type OutsideArgs = {
  readonly args: readonly { readonly index: number; readonly raw: string }[];
  /**
   * Index in `exec` where options added by the server go: at the `--` that ends the options, or the
   * end. Options there come after the model's, so rg gives them precedence.
   */
  readonly optionsAt: number;
};

const NO_OUTSIDE: OutsideArgs = { args: [], optionsAt: 0 };

export const GIT_SUBCOMMANDS = [
  "log",
  "show",
  "diff",
  "status",
  "blame",
  "ls-files",
  "rev-parse",
  "grep",
] as const;
type GitSubcommand = (typeof GIT_SUBCOMMANDS)[number];

function isGitSubcommand(input: string): input is GitSubcommand {
  return GIT_SUBCOMMANDS.some((name) => name === input);
}

type OptionRules = {
  /** Long option names (without `--`) that are rejected, including any abbreviation of them. */
  readonly long: readonly string[];
  /** Short option letters rejected anywhere in a `-abc` cluster. */
  readonly short: string;
  /**
   * Options whose next argument is a pattern, not a path, so it skips the option and path checks.
   * Only commands where the option really takes a value may list it: for `git blame`, `-e` is the
   * boolean `--show-email`, and skipping the next token would let `--contents=/etc/passwd` through.
   */
  readonly patternOptions?: readonly string[];
};

/** `-e <pattern>` / `--regexp <pattern>` for `git grep` and `rg`. */
const PATTERN_OPTIONS = ["-e", "--regexp"] as const;

/** Options every allowed git subcommand rejects. */
const GIT_COMMON: OptionRules = {
  long: [
    "output", // log/show/diff: write the diff to a file
    "ext-diff", // run diff.external
    "textconv", // run a textconv filter program (also rejects the --text spelling of -a)
    "no-index", // diff/grep: compare or search files outside the repository
  ],
  short: "",
};

const GIT_EXTRA: Readonly<Record<GitSubcommand, OptionRules>> = {
  log: { long: [], short: "" },
  show: { long: [], short: "" },
  diff: { long: [], short: "" },
  status: { long: [], short: "" },
  "rev-parse": { long: [], short: "" },
  blame: {
    long: ["contents", "ignore-revs-file"], // read an arbitrary file
    short: "S", // -S <revs-file>
  },
  "ls-files": { long: ["exclude-from"], short: "X" }, // read an arbitrary file
  grep: {
    long: ["open-files-in-pager", "file"], // run a pager program; read patterns from a file
    short: "Of",
    patternOptions: PATTERN_OPTIONS,
  },
};

const RG_RULES: OptionRules = {
  long: [
    "pre", // run a preprocessor program per file
    "pre-glob",
    "hostname-bin", // run a program
    "follow", // follow symlinks out of the worktree
    "file", // read patterns from a file
    "ignore-file", // read an arbitrary file
  ],
  short: "Lf",
  patternOptions: PATTERN_OPTIONS,
};

function deniedOption(token: string, rules: OptionRules): string | undefined {
  if (token.startsWith("--")) {
    const name = token.slice(2).split("=", 1)[0] ?? "";
    if (name === "") return undefined;
    const hit = rules.long.find((denied) => denied.startsWith(name));
    return hit === undefined ? undefined : `--${hit}`;
  }
  if (token.startsWith("-") && token.length > 1) {
    const hit = Array.from(token.slice(1)).find((letter) => rules.short.includes(letter));
    return hit === undefined ? undefined : `-${hit}`;
  }
  return undefined;
}

/** True when `token` is absolute or `..` climbs out of the working directory. */
function escapesLexically(token: string): boolean {
  if (token.startsWith("/") || token.startsWith("~") || token.includes("\\")) return true;
  const normalized = posix.normalize(token);
  return normalized === ".." || normalized.startsWith("../");
}

/**
 * Walk `args`: reject denied options before `--`, reject positional arguments that are absolute or
 * escape with `..`, and collect positional arguments as path candidates. With `allowOutside`,
 * `/…` and `~/…` positionals are collected in `outside` (indices into `args`) instead.
 */
function checkArgs(
  args: readonly string[],
  rules: OptionRules,
  allowOutside = false,
):
  | { readonly ok: true; readonly pathArgs: string[]; readonly outside: OutsideArgs }
  | { readonly ok: false; readonly reason: string } {
  const pathArgs: string[] = [];
  const outside: { index: number; raw: string }[] = [];
  let optionsAt = args.length;
  let optionsEnded = false;
  let nextIsPattern = false;
  for (const [index, token] of args.entries()) {
    if (nextIsPattern) {
      nextIsPattern = false;
      continue;
    }
    if (!optionsEnded && token === "--") {
      optionsEnded = true;
      optionsAt = index;
      continue;
    }
    if (!optionsEnded && token.startsWith("-") && token !== "-") {
      const denied = deniedOption(token, rules);
      if (denied !== undefined)
        return { ok: false, reason: `Option ${denied} is not allowed (${token}).` };
      if (rules.patternOptions?.includes(token) === true) nextIsPattern = true;
      continue;
    }
    if (allowOutside && isOutsidePath(token) && !token.includes("\\")) {
      outside.push({ index, raw: token });
      continue;
    }
    if (escapesLexically(token)) {
      return {
        ok: false,
        reason: `Argument "${token}" is an absolute path or leaves the worktree. Use repo-relative paths; pass a pattern starting with / via -e.`,
      };
    }
    pathArgs.push(token);
  }
  return { ok: true, pathArgs, outside: { args: outside, optionsAt } };
}

/**
 * `git branch` and `git worktree` also write, so only their listing forms are allowed, and by an
 * allow-list of options rather than a deny-list: an abbreviation (`--del`) or a new write option
 * still goes to the user.
 */
type ListingRules = {
  /** Long option names (without `--`, before any `=`) that only list. Exact names only. */
  readonly long: readonly string[];
  /** Short option letters that only list. */
  readonly short: string;
  /** Options that switch to list mode, where positionals are patterns or commits, not names. */
  readonly listMode: readonly string[];
};

const GIT_BRANCH_LISTING: ListingRules = {
  long: [
    "list",
    "all",
    "remotes",
    "verbose",
    "contains",
    "no-contains",
    "merged",
    "no-merged",
    "points-at",
    "sort",
    "format",
    "show-current",
    "column",
    "no-column",
    "color",
    "no-color",
    "ignore-case",
    "abbrev",
    "no-abbrev",
    "omit-empty",
  ],
  short: "arvli",
  // git-branch(1): each of these implies --list.
  listMode: [
    "--list",
    "-l",
    "--contains",
    "--no-contains",
    "--merged",
    "--no-merged",
    "--points-at",
  ],
};

const WORKTREE_LIST_OPTIONS = ["--porcelain", "-v", "--verbose", "-z"] as const;

function notListing(token: string, rules: ListingRules): string | undefined {
  if (token.startsWith("--")) {
    const name = token.slice(2).split("=", 1)[0] ?? "";
    return rules.long.includes(name) ? undefined : `--${name}`;
  }
  const hit = Array.from(token.slice(1)).find((letter) => !rules.short.includes(letter));
  return hit === undefined ? undefined : `-${hit}`;
}

/** `git branch …` when it only lists; otherwise why it needs approval. */
function checkGitBranch(rest: readonly string[]): ArgvDecision {
  let optionsEnded = false;
  let listMode = false;
  const positionals: string[] = [];
  for (const token of rest) {
    if (!optionsEnded && token === "--") {
      optionsEnded = true;
      continue;
    }
    if (!optionsEnded && token.startsWith("-") && token !== "-") {
      const denied = notListing(token, GIT_BRANCH_LISTING);
      if (denied !== undefined) {
        return { ok: false, reason: `Option ${denied} is not allowed (${token}).` };
      }
      const name = token.split("=", 1)[0] ?? token;
      if (GIT_BRANCH_LISTING.listMode.includes(name)) listMode = true;
      continue;
    }
    if (escapesLexically(token)) {
      return {
        ok: false,
        reason: `Argument "${token}" is an absolute path or leaves the worktree.`,
      };
    }
    positionals.push(token);
  }
  if (positionals.length > 0 && !listMode) {
    return {
      ok: false,
      reason: "git branch <name> creates a branch. To list, pass --list <pattern>.",
    };
  }
  return {
    ok: true,
    argv: ["git", "branch", ...rest],
    exec: safeGitArgv("branch", rest),
    pathArgs: [],
    outside: NO_OUTSIDE,
  };
}

/** `git worktree list [--porcelain|-v|-z]`; every other worktree command needs approval. */
function checkGitWorktree(rest: readonly string[]): ArgvDecision {
  const [action, ...options] = rest;
  const listing =
    action === "list" &&
    options.every((token) => WORKTREE_LIST_OPTIONS.some((allowed) => allowed === token));
  if (!listing) {
    return {
      ok: false,
      reason: `only git worktree list [${WORKTREE_LIST_OPTIONS.join("|")}] runs without approval.`,
    };
  }
  return {
    ok: true,
    argv: ["git", "worktree", ...rest],
    exec: safeGitArgv("worktree", rest),
    pathArgs: [],
    outside: NO_OUTSIDE,
  };
}

const GIT_LISTING_FORMS = "branch (listing), worktree list";

function describeAllowlist(allowlist: RunAllowlist): string {
  const configured = allowlist.commands.map(
    (c) => `"${c.argv.join(" ")}"${c.extraArgs === "none" ? "" : " [args]"}`,
  );
  return [`git ${GIT_SUBCOMMANDS.join("|")}`, `git ${GIT_LISTING_FORMS}`, "rg", ...configured].join(
    ", ",
  );
}

export { describeAllowlist };

function matchConfigured(
  argv: readonly [string, ...string[]],
  allowlist: RunAllowlist,
): ArgvDecision | undefined {
  for (const command of allowlist.commands) {
    const prefixMatches = command.argv.every((part, index) => argv[index] === part);
    if (!prefixMatches) continue;
    if (argv.length === command.argv.length) {
      return { ok: true, argv, exec: argv, pathArgs: [], outside: NO_OUTSIDE };
    }
    if (command.extraArgs === "none") continue;
    const rest = argv.slice(command.argv.length);
    // A saved command takes no options: the call falls through to the normal checks.
    if (command.extraArgs === "paths" && rest.some((token) => token.startsWith("-"))) continue;
    const extra = checkArgs(rest, { long: [], short: "" });
    if (!extra.ok) return extra;
    return { ok: true, argv, exec: argv, pathArgs: extra.pathArgs, outside: NO_OUTSIDE };
  }
  return undefined;
}

/** Decide whether `run` may execute `argv`. */
export function checkRunArgv(argv: readonly string[], allowlist: RunAllowlist): ArgvDecision {
  const [program, ...args] = argv;
  if (program === undefined) return { ok: false, reason: "argv is empty.", hard: true };
  const full: readonly [string, ...string[]] = [program, ...args];
  if (argv.some((token) => token.includes("\0")))
    return { ok: false, reason: "argv contains a NUL byte.", hard: true };

  const configured = matchConfigured(full, allowlist);
  if (configured !== undefined) return configured;

  if (program === "git") {
    const [subcommand, ...rest] = args;
    if (subcommand === undefined) return { ok: false, reason: "git needs a subcommand." };
    if (subcommand.startsWith("-")) {
      return {
        ok: false,
        reason: `git options before the subcommand are not allowed (${subcommand}).`,
      };
    }
    if (subcommand === "branch") return checkGitBranch(rest);
    if (subcommand === "worktree") return checkGitWorktree(rest);
    if (!isGitSubcommand(subcommand)) {
      return {
        ok: false,
        reason: `git ${subcommand} is not allowed. Allowed: git ${GIT_SUBCOMMANDS.join(", ")}, ${GIT_LISTING_FORMS}.`,
      };
    }
    const extra = GIT_EXTRA[subcommand];
    const checked = checkArgs(rest, {
      long: [...GIT_COMMON.long, ...extra.long],
      short: GIT_COMMON.short + extra.short,
      patternOptions: extra.patternOptions,
    });
    if (!checked.ok) return checked;
    return {
      ok: true,
      argv: full,
      exec: safeGitArgv(subcommand, rest),
      pathArgs: checked.pathArgs,
      outside: NO_OUTSIDE,
    };
  }

  if (program === "rg") {
    const checked = checkArgs(args, RG_RULES, true);
    if (!checked.ok) return checked;
    // `exec` is `full`: shift indices past the program name.
    const outside: OutsideArgs = {
      args: checked.outside.args.map((arg) => ({ index: arg.index + 1, raw: arg.raw })),
      optionsAt: checked.outside.optionsAt + 1,
    };
    return { ok: true, argv: full, exec: full, pathArgs: checked.pathArgs, outside };
  }

  return {
    ok: false,
    reason: `"${program}" is not on the allowlist.`,
  };
}
