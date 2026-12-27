/**
 * Tells how much a shell command loads the machine: test runs, type checks, builds, linters and
 * benchmarks. It reads the text only, so a script with a plain name (`./run.sh`) is not found, and
 * a wrong hit only means that the command may wait for a slot.
 */
import { basename } from "node:path";
import { parse } from "shell-quote";
import { asOneLine } from "@/features/canopy-node/shell-writes";

/**
 * `part`: a few can run side by side. `full`: a whole test suite, which uses every core by itself.
 * `quiet`: a timing, which nothing else may disturb; the node marks it with {@link QUIET_MARK}.
 */
export type Load = "part" | "full" | "quiet";
const ORDER = ["part", "full", "quiet"] as const satisfies readonly Load[];

export const QUIET_MARK = "CANOPY_QUIET=1";

/** The heaviest of `loads`; undefined when none loads the machine. */
export function heaviest(loads: Iterable<Load | undefined>): Load | undefined {
  const found = new Set(loads);
  return ORDER.findLast((load) => found.has(load));
}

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
const TEST_PROGRAMS = new Set(["vitest", "jest", "playwright", "cypress", "pytest"]);
const TEST_WORD = /(^|[:/._-])(tests?|ci|e2e|vitest|jest|playwright|pytest)($|[:/._-])/;
/** Task runners whose `check` recipe usually runs the tests too; `bun check` and others do not. */
const TASK_RUNNERS = new Set(["just", "make"]);
/** `a.test.ts`, `test_a.py`, `src/a.spec.tsx:12`: the run is limited to files. */
const FILE_ARG = /\.[cm]?[jt]sx?(:\d+)*$|\.(py|go|rs|swift)(::?.*)?$/;
/** Runner subcommands whose arguments name packages, not work. */
const INSTALLS = new Set(["add", "ci", "i", "install", "remove", "uninstall", "update"]);
const PACKAGE_MANAGERS = new Set(["npm", "pnpm", "yarn", "bun"]);

function testLoad(args: readonly string[]): Load {
  return args.some((arg) => FILE_ARG.test(arg)) ? "part" : "full";
}

function commandLoad(words: readonly string[], depth: number): Load | undefined {
  let start = 0;
  let isWrapped = false;
  for (; start < words.length; start += 1) {
    const word = words[start] ?? "";
    if (word === QUIET_MARK) return "quiet";
    if (LEADING.has(basename(word))) isWrapped = true;
    else if (!/^\w+=/.test(word) && !(isWrapped && /^(-|\d)/.test(word))) break;
  }
  const program = basename(words[start] ?? "");
  const args = words.slice(start + 1);
  if (SHELLS.has(program)) {
    const flag = args.findIndex((arg) => /^-[a-z]*c[a-z]*$/.test(arg));
    return flag === -1 ? undefined : scriptLoad(args[flag + 1] ?? "", depth + 1);
  }
  if (TEST_PROGRAMS.has(program)) return testLoad(args);
  if (HEAVY_PROGRAMS.has(program)) return "part";
  if (!RUNNERS.has(program)) return undefined;
  if (PACKAGE_MANAGERS.has(program) && INSTALLS.has(args.find((a) => !a.startsWith("-")) ?? "")) {
    return undefined;
  }
  // Not paths: `bun check -p tsconfig.test.json` and `node bench/test-speed.mjs` run no suite.
  const names = args.filter((arg) => /^[\w:@-]+$/.test(arg));
  const isTest = names.some(
    (arg) => TEST_WORD.test(arg) || (TASK_RUNNERS.has(program) && arg === "check"),
  );
  if (isTest) return testLoad(args);
  return args.some((arg) => HEAVY_WORD.test(arg)) ? "part" : undefined;
}

function scriptLoad(script: string, depth: number): Load | undefined {
  if (depth > MAX_DEPTH) return undefined;
  const loads: (Load | undefined)[] = [];
  let words: string[] = [];
  for (const entry of parse(asOneLine(script), (name) => `$${name}`)) {
    if (typeof entry === "string") words.push(entry);
    else if ("comment" in entry) break;
    else if (entry.op === "glob") words.push(entry.pattern);
    else if (![">", ">>", ">&", "<", "<<<"].includes(entry.op)) {
      loads.push(commandLoad(words, depth));
      words = [];
    }
  }
  return heaviest([...loads, commandLoad(words, depth)]);
}

/** How much `command` loads the machine; undefined: hardly, so it never waits. */
export function loadOf(command: string): Load | undefined {
  return scriptLoad(command, 0);
}
