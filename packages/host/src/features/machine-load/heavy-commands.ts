/**
 * Tells which shell commands load the machine: test runs, type checks, builds, linters and
 * benchmarks. It reads the text only, so a script with a plain name (`./run.sh`) is not found, and
 * a wrong hit only means that the command may wait for a slot.
 */
import { basename } from "node:path";
import { parse } from "shell-quote";
import { asOneLine } from "@/features/canopy-node/shell-writes";

const MAX_DEPTH = 4;
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh"]);
/** Words before a command: wrappers and shell keywords. */
const LEADING = new Set([
  ..."sudo env command nohup time timeout nice xargs exec".split(" "),
  ..."if then else elif do while until ! {".split(" "),
]);
const HEAVY_PROGRAMS = new Set(
  "vitest jest playwright cypress tsc tsgo pytest mypy eslint oxlint xcodebuild gradle gradlew mvn webpack".split(
    " ",
  ),
);
/** Programs that run a named script, recipe or subcommand. */
const RUNNERS = new Set(
  "just make npm pnpm yarn bun bunx npx node deno cargo go swift dotnet turbo nx vite uv python python3".split(
    " ",
  ),
);
const HEAVY_WORD =
  /(^|[:/._-])(tests?|check|typecheck|type-check|build|lint|clippy|bench|e2e|ci|vitest|jest|playwright|tsc|pytest)($|[:/._-])/;
/** Runner subcommands whose arguments name packages, not work. */
const INSTALLS = new Set(["add", "ci", "i", "install", "remove", "uninstall", "update"]);
const PACKAGE_MANAGERS = new Set(["npm", "pnpm", "yarn", "bun"]);

function isHeavy(words: readonly string[], depth: number): boolean {
  let start = 0;
  let isWrapped = false;
  for (; start < words.length; start += 1) {
    const word = words[start] ?? "";
    if (LEADING.has(basename(word))) isWrapped = true;
    else if (!/^\w+=/.test(word) && !(isWrapped && /^(-|\d)/.test(word))) break;
  }
  const program = basename(words[start] ?? "");
  const args = words.slice(start + 1);
  if (SHELLS.has(program)) {
    const flag = args.findIndex((arg) => /^-[a-z]*c[a-z]*$/.test(arg));
    return flag !== -1 && scriptIsHeavy(args[flag + 1] ?? "", depth + 1);
  }
  if (HEAVY_PROGRAMS.has(program)) return true;
  if (!RUNNERS.has(program)) return false;
  if (PACKAGE_MANAGERS.has(program) && INSTALLS.has(args.find((a) => !a.startsWith("-")) ?? "")) {
    return false;
  }
  return args.some((arg) => HEAVY_WORD.test(arg));
}

function scriptIsHeavy(script: string, depth: number): boolean {
  if (depth > MAX_DEPTH) return false;
  let words: string[] = [];
  for (const entry of parse(asOneLine(script), (name) => `$${name}`)) {
    if (typeof entry === "string") words.push(entry);
    else if ("comment" in entry) break;
    else if (entry.op === "glob") words.push(entry.pattern);
    else if (![">", ">>", ">&", "<", "<<<"].includes(entry.op)) {
      if (isHeavy(words, depth)) return true;
      words = [];
    }
  }
  return isHeavy(words, depth);
}

export function isHeavyCommand(command: string): boolean {
  return scriptIsHeavy(command, 0);
}
