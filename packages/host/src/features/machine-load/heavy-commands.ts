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
  ..."sudo env command nohup time timeout gtimeout caffeinate nice xargs exec".split(" "),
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
/** `scripts/run-tests.sh`, `journey.sh`: scripts that start browsers or test runs. */
const HEAVY_SCRIPT = /(^|[._-])(tests?|e2e|ci|bench|journey)\.sh$/;
/** `perl -e 'alarm 60; exec @ARGV' <command>`: the time limit of a Mac, which has no `timeout`. */
const PERL_WRAPPER = /\bexec\b.*@ARGV/;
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

/** One simple command of a script. */
type Command = {
  readonly program: string;
  readonly args: readonly string[];
  /** It carries {@link QUIET_MARK}. */
  readonly isQuiet: boolean;
};

function toCommand(words: readonly string[]): Command {
  let start = 0;
  let isWrapped = false;
  let isQuiet = false;
  for (; start < words.length; start += 1) {
    const word = words[start] ?? "";
    if (word === QUIET_MARK) isQuiet = true;
    if (LEADING.has(basename(word))) isWrapped = true;
    else if (word === "perl" && PERL_WRAPPER.test(words[start + 2] ?? "")) {
      isWrapped = true;
      start += 2;
    } else if (!/^\w+=/.test(word) && !(isWrapped && /^(-|\d)/.test(word))) break;
  }
  return { program: basename(words[start] ?? ""), args: words.slice(start + 1), isQuiet };
}

function commandLoad({ program, args, isQuiet }: Command): Load | undefined {
  if (isQuiet) return "quiet";
  if (TEST_PROGRAMS.has(program)) return testLoad(args);
  if (HEAVY_PROGRAMS.has(program)) return "part";
  const script = SHELLS.has(program) ? basename(args[0] ?? "") : program;
  if (HEAVY_SCRIPT.test(script)) return args.includes("--list") ? undefined : "part";
  if (!RUNNERS.has(program)) return undefined;
  if (PACKAGE_MANAGERS.has(program) && INSTALLS.has(args.find((a) => !a.startsWith("-")) ?? "")) {
    return undefined;
  }
  // `for s in typecheck lint; do just $s; done`: the recipe is not known here.
  if (TASK_RUNNERS.has(program) && args[0]?.startsWith("$") === true) return "part";
  // Not paths: `bun check -p tsconfig.test.json` and `node bench/test-speed.mjs` run no suite.
  const names = args.filter((arg) => /^[\w:@-]+$/.test(arg));
  const isTest = names.some(
    (arg) => TEST_WORD.test(arg) || (TASK_RUNNERS.has(program) && arg === "check"),
  );
  if (isTest) return testLoad(args);
  return args.some((arg) => HEAVY_WORD.test(arg)) ? "part" : undefined;
}

/** The commands of `script`, with those of a `bash -c '…'` after it. */
function commandsIn(script: string, depth = 0): Command[] {
  if (depth > MAX_DEPTH) return [];
  const commands: Command[] = [];
  let words: string[] = [];
  const add = () => {
    const command = toCommand(words);
    commands.push(command);
    words = [];
    if (!SHELLS.has(command.program)) return;
    const flag = command.args.findIndex((arg) => /^-[a-z]*c[a-z]*$/.test(arg));
    if (flag !== -1) commands.push(...commandsIn(command.args[flag + 1] ?? "", depth + 1));
  };
  for (const entry of parse(asOneLine(script), (name) => `$${name}`)) {
    if (typeof entry === "string") words.push(entry);
    else if ("comment" in entry) break;
    else if (entry.op === "glob") words.push(entry.pattern);
    else if (![">", ">>", ">&", "<", "<<<"].includes(entry.op)) add();
  }
  add();
  return commands;
}

/** How much `command` loads the machine; undefined: hardly, so it never waits. */
export function loadOf(command: string): Load | undefined {
  return heaviest(commandsIn(command).map(commandLoad));
}

const CANOPY_CLI = new Set(["canopy", "canopy-cli.sh"]);

/**
 * True when `command` waits for another session through the canopy command line. Beside heavy work
 * it would hold the machine while that session may need a turn of its own, so both would stand still.
 */
export function waitsForSession(command: string): boolean {
  return commandsIn(command).some(({ program, args }) => {
    // `bash scripts/canopy-cli.sh …`
    const [name = "", ...rest] = SHELLS.has(program) ? args : [program, ...args];
    if (!CANOPY_CLI.has(basename(name))) return false;
    const action = rest.find((arg) => !arg.startsWith("-"));
    return action === "wait" || (action === "send" && rest.includes("--wait"));
  });
}
