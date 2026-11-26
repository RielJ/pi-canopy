/**
 * Tells a shell command that only looks around (`cat`, `sed -n`, `grep`, `git log`) from one that
 * changes something, so the transcript can fold it into an "Explored" line with the reads and
 * searches. `shell-quote` tokenizes each line (quotes, escapes, `&&`, `|`, `;`, redirects). Every
 * simple command must be on the read list and every redirect must point at `/dev/null` or another
 * file descriptor; anything the parser or the list does not know counts as a change. Display only:
 * nothing here guards what a command may do.
 */
import { parse, type ParseEntry } from "shell-quote";

/** Commands that only print what they read, whatever their arguments. */
const READERS: ReadonlySet<string> = new Set([
  "basename",
  "cat",
  "cd",
  "column",
  "cut",
  "diff",
  "dirname",
  "du",
  "echo",
  "egrep",
  "fd",
  "fgrep",
  "file",
  "grep",
  "head",
  "jq",
  "ls",
  "nl",
  "printf",
  "pwd",
  "realpath",
  "rg",
  "sort",
  "stat",
  "tail",
  "tr",
  "tree",
  "true",
  "uniq",
  "wc",
  "which",
]);

/** Git subcommands that only read the repository. */
const GIT_READERS: ReadonlySet<string> = new Set([
  "blame",
  "cat-file",
  "diff",
  "grep",
  "log",
  "ls-files",
  "ls-tree",
  "merge-base",
  "rev-parse",
  "shortlog",
  "show",
  "status",
]);

/** Git global options whose value is the next word. */
const GIT_OPTIONS_WITH_VALUE: ReadonlySet<string> = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
]);

/** `find` actions that run or delete something. */
const FIND_ACTIONS: ReadonlySet<string> = new Set([
  "-delete",
  "-exec",
  "-execdir",
  "-ok",
  "-okdir",
  "-fprint",
  "-fprint0",
  "-fprintf",
  "-fls",
]);

/** Operators that join simple commands. */
const JOINS: ReadonlySet<string> = new Set(["&&", "||", ";", "|", "|&"]);

/** Keep variables as written (`$G`), instead of shell-quote's default of expanding them to "". */
function keepVariable(name: string): string {
  return `$${name}`;
}

function isGitRead(args: readonly string[]): boolean {
  let index = 0;
  while (index < args.length) {
    const word = args[index] ?? "";
    if (GIT_OPTIONS_WITH_VALUE.has(word)) index += 2;
    else if (word.startsWith("-")) index += 1;
    else break;
  }
  const subcommand = args[index];
  if (subcommand === undefined) return false;
  if (GIT_READERS.has(subcommand)) return true;
  // `git branch` lists; `git branch name` creates one.
  return subcommand === "branch" && args.slice(index + 1).every((word) => word.startsWith("-"));
}

function isReadingCommand(words: readonly string[]): boolean {
  const [first, ...args] = words;
  if (first === undefined) return true;
  const name = first.split("/").at(-1) ?? first;
  if (READERS.has(name)) return true;
  switch (name) {
    case "sed":
      return !args.some((word) => /^-[a-zA-Z]*i/.test(word) || word.startsWith("--in-place"));
    case "find":
      return !args.some((word) => FIND_ACTIONS.has(word));
    case "git":
      return isGitRead(args);
    default:
      return false;
  }
}

/** A redirect that writes nothing: to `/dev/null`, or onto another descriptor (`2>&1`). */
function isHarmlessRedirect(op: string, target: ParseEntry | undefined): boolean {
  if (typeof target !== "string") return false;
  if (op === ">&") return /^\d+$/.test(target) || target === "/dev/null";
  return (op === ">" || op === ">>") && target === "/dev/null";
}

/**
 * The simple commands on one line, or undefined when the line holds something that is not a
 * plain command list: a write redirect, a subshell, a substitution, a heredoc, a background job.
 */
function simpleCommands(line: string): string[][] | undefined {
  const entries = parse(line, keepVariable);
  const commands: string[][] = [[]];
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (entry === undefined) continue;
    if (typeof entry === "string") {
      // A descriptor number before a redirect (`2>&1`) is not an argument.
      const next = entries[index + 1];
      if (
        /^\d$/.test(entry) &&
        typeof next === "object" &&
        "op" in next &&
        next.op.startsWith(">")
      ) {
        continue;
      }
      commands.at(-1)?.push(entry);
    } else if ("comment" in entry) {
      break;
    } else if (entry.op === "glob") {
      commands.at(-1)?.push(entry.pattern);
    } else if (JOINS.has(entry.op)) {
      commands.push([]);
    } else if (entry.op === "<") {
      index += 1;
    } else if (isHarmlessRedirect(entry.op, entries[index + 1])) {
      index += 1;
    } else {
      return undefined;
    }
  }
  return commands;
}

/** True when every command in `command` only reads; false for anything that may change a file. */
export function isReadOnlyCommand(command: string): boolean {
  if (command.trim() === "" || command.includes("`") || command.includes("$(")) return false;
  for (const line of command.split(/\r?\n/)) {
    const commands = simpleCommands(line);
    if (commands === undefined || !commands.every(isReadingCommand)) return false;
  }
  return true;
}

/** One `cd <dir> &&` or `cd <dir>;` at the start of a command line. */
const LEADING_CD = /^cd\s+(?:"[^"]*"|'[^']*'|[^\s;&|]+)\s*(?:&&|;)\s*/;

/**
 * A command as one short line for its transcript row: leading `cd <dir> &&` steps dropped (the
 * worktree path says nothing) and whitespace folded. The full command stays in the opened row.
 */
export function commandLabel(command: string): string {
  let label = command.replaceAll(/\s+/g, " ").trim();
  for (let match = LEADING_CD.exec(label); match !== null; match = LEADING_CD.exec(label)) {
    label = label.slice(match[0].length);
  }
  return label;
}
