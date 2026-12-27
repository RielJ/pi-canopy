/**
 * Finds what a shell command would change on disk, for a node whose policy has `writes: false`.
 * `node-guard.ts` checks path arguments; this reads the text of a `bash` call.
 *
 * Caught: a redirect to a file (`>`, `>>`), programs that change files (`rm`, `mv`, `tee`, ...),
 * in-place edits (`sed -i`, `perl -i`), `find -delete`, git subcommands that change the worktree or
 * the branch, and package managers that install. They are found behind `sudo`, `env`, `xargs` and
 * similar wrappers, in the script after `sh -c`, and after `find -exec`.
 *
 * Writes to `/dev` and the temp folders are allowed.
 *
 * Not caught: scripts and tools that write files themselves (`python x.py`, `make`, a formatter),
 * `"$(rm x)"` inside double quotes, and names built at run time. The check makes a node ask before
 * it builds; it is not a security boundary.
 */
import { tmpdir } from "node:os";
import { basename, normalize, resolve } from "node:path";
import { parse } from "shell-quote";
import { tempFolders } from "./temp-folders";

const MAX_DEPTH = 8;

const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh"]);
/** Programs that run the command after them. */
const WRAPPERS = new Set(["sudo", "env", "command", "nohup", "time", "timeout", "nice", "xargs"]);
/** Every path they name is changed. */
const CHANGES_ALL = new Set([
  "rm",
  "rmdir",
  "mv",
  "mkdir",
  "touch",
  "tee",
  "truncate",
  "chmod",
  "chown",
  "patch",
  "unlink",
]);
/** Only the last path they name is changed. */
const CHANGES_LAST = new Set(["cp", "ln", "install", "rsync"]);
const GIT_CHANGES = new Set([
  "add",
  "am",
  "apply",
  "checkout",
  "cherry-pick",
  "clean",
  "commit",
  "merge",
  "mv",
  "pull",
  "rebase",
  "reset",
  "restore",
  "revert",
  "rm",
  "stash",
  "switch",
]);
const GIT_OPTIONS_WITH_VALUE = new Set(["-C", "-c", "--git-dir", "--work-tree"]);
const PACKAGE_MANAGERS = new Set(["npm", "pnpm", "yarn", "bun"]);
const PACKAGE_CHANGES = new Set(["add", "ci", "i", "install", "remove", "uninstall", "update"]);

/** True for a path a node may write without changing the project. */
function isScratch(raw: string): boolean {
  const path = normalize(raw);
  if (path.startsWith("/dev/")) return true;
  const folders = tempFolders();
  const names = folders.includes(resolve(tmpdir())) ? ["$TMPDIR", "${TMPDIR}"] : [];
  return [...folders, ...names].some((folder) => path.startsWith(`${folder}/`));
}

/**
 * The command with each line break and backtick outside quotes as `;`: `shell-quote` reads a line
 * break as a space. The bodies of here-documents are dropped, since they are data.
 */
export function asOneLine(command: string): string {
  const script = command.replace(
    /(<<-?\s*(['"]?)(\w+)\2[^\n]*)\n[\s\S]*?\n[ \t]*\3(?=\n|$)/g,
    "$1",
  );
  let quote = "";
  let line = "";
  for (let index = 0; index < script.length; index += 1) {
    const char = script[index] ?? "";
    if (char === "\\" && quote !== "'") {
      const next = script[index + 1] ?? "";
      // A backslash at the end of a line continues it.
      line += next === "\n" ? " " : char + next;
      index += 1;
    } else if (quote === "" && (char === "\n" || char === "`")) {
      line += " ; ";
    } else {
      if (quote === "" && (char === "'" || char === '"')) quote = char;
      else if (char === quote) quote = "";
      line += char;
    }
  }
  return line;
}

const operands = (args: readonly string[]): string[] => args.filter((arg) => !arg.startsWith("-"));

function gitChange(args: readonly string[]): string | undefined {
  let index = 0;
  while (args[index]?.startsWith("-") === true) {
    index += GIT_OPTIONS_WITH_VALUE.has(args[index] ?? "") ? 2 : 1;
  }
  const [subcommand, verb] = args.slice(index);
  if (subcommand === undefined || !GIT_CHANGES.has(subcommand)) return undefined;
  if (subcommand === "stash" && (verb === "list" || verb === "show")) return undefined;
  return `git ${subcommand}`;
}

function commandChange(words: readonly string[], depth: number): string | undefined {
  let start = 0;
  let isWrapped = false;
  for (; start < words.length; start += 1) {
    const word = words[start] ?? "";
    if (WRAPPERS.has(basename(word))) isWrapped = true;
    // An assignment before the command, or a wrapper's own option or number (`timeout 5`).
    else if (!/^\w+=/.test(word) && !(isWrapped && /^(-|\d)/.test(word))) break;
  }
  const program = basename(words[start] ?? "");
  const args = words.slice(start + 1);
  if (SHELLS.has(program)) {
    const flag = args.findIndex((arg) => /^-[a-z]*c[a-z]*$/.test(arg));
    const script = flag === -1 ? undefined : args[flag + 1];
    return script === undefined ? undefined : scriptChange(script, depth + 1);
  }
  if (program === "eval") return scriptChange(args.join(" "), depth + 1);
  if (program === "git") return gitChange(args);
  if (program === "find") {
    if (args.includes("-delete")) return "find -delete";
    const exec = args.findIndex((arg) => /^-(exec|ok)(dir)?$/.test(arg));
    return exec === -1 ? undefined : commandChange(args.slice(exec + 1), depth);
  }
  if (program === "sed" || program === "perl") {
    const isInPlace = args.some((arg) => /^(-[a-zA-Z]*i|--in-place)/.test(arg));
    return isInPlace ? `${program} -i` : undefined;
  }
  if (PACKAGE_MANAGERS.has(program)) {
    const verb = operands(args)[0];
    return verb !== undefined && PACKAGE_CHANGES.has(verb) ? `${program} ${verb}` : undefined;
  }
  const paths = operands(args);
  if (CHANGES_LAST.has(program)) {
    const target = paths.at(-1);
    return target !== undefined && isScratch(target) ? undefined : program;
  }
  if (!CHANGES_ALL.has(program)) return undefined;
  return paths.length > 0 && paths.every(isScratch) ? undefined : program;
}

function scriptChange(script: string, depth: number): string | undefined {
  if (depth > MAX_DEPTH) return "a deeply nested shell";
  const entries = parse(asOneLine(script), (name) => `$${name}`);
  let words: string[] = [];
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (entry === undefined) continue;
    if (typeof entry === "string") {
      words.push(entry);
    } else if ("comment" in entry) {
      break;
    } else if (entry.op === "glob") {
      words.push(entry.pattern);
    } else if (entry.op === ">" || entry.op === ">>" || entry.op === ">&") {
      const target = entries[index + 1];
      if (typeof target !== "string") continue;
      index += 1;
      // `2>&1` names a descriptor, not a file.
      const isDescriptor = entry.op === ">&" && /^(\d+|-)$/.test(target);
      if (!isDescriptor && !isScratch(target)) return `a redirect to ${target}`;
    } else if (entry.op !== "<" && entry.op !== "<<<") {
      const change = commandChange(words, depth);
      if (change !== undefined) return change;
      words = [];
    }
  }
  return commandChange(words, depth);
}

/** What in `command` would change files, for the refusal; undefined when nothing was found. */
export function shellWrite(command: string): string | undefined {
  return scriptChange(command, 0);
}
