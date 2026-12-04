/**
 * Heavy test commands a build node must send through `run_check` (tree workflow U3), so parallel
 * nodes queue their test runs instead of overloading the machine. The build guard refuses them in
 * `bash` with a pointer to `run_check`.
 *
 * A pattern is a list of words. Its first word must sit in command position: the program itself,
 * or the word after a runner (`npx`, `pnpm exec`, `pnpm`, `env`, `time`, ...), so `rg vitest src`
 * still runs. Its other words must follow in order, with anything in between: `pnpm --filter x
 * test` matches `pnpm test`. Words compare by basename, so `./node_modules/.bin/vitest` matches.
 * A pattern word ending in `*` is a prefix: `pnpm test:*` matches `pnpm test:e2e:full`.
 *
 * This steers an agent toward the queue; it is not a security boundary. A test run hidden in a
 * script (`sh -c`, `make test`, `./run.sh`) is not caught.
 */
import { basename } from "node:path";
import { parse } from "shell-quote";

export type HeavyCommandPattern = readonly [string, ...string[]];

export const DEFAULT_HEAVY_COMMANDS: readonly HeavyCommandPattern[] = [
  // Test runners. Keep in sync with DEFAULT_TEST_RUNNERS in the pi agent's
  // extensions/subagents/test-coordinator/rules.ts, which shares the pi-check lock.
  ["vitest"],
  ["jest"],
  ["mocha"],
  ["playwright"],
  ["cypress"],
  ["pytest"],
  ["uv", "run", "pytest"],
  ["python", "-m", "pytest"],
  ["python3", "-m", "pytest"],
  ["go", "test"],
  ["cargo", "test"],
  // Heavy for load, not a test runner, so only Canopy lists it.
  ["tsc", "-b"],
  ["tsc", "--build"],
  ["pnpm", "test"],
  ["npm", "test"],
  ["yarn", "test"],
  ["bun", "test"],
  // Root scripts such as `test:e2e:full` or `test:unit` run the same suites.
  ["pnpm", "test:*"],
  ["npm", "test:*"],
  ["yarn", "test:*"],
  ["bun", "test:*"],
  // Task-runner recipes that wrap the suites. `e2e` is exact: `e2e-ui` and `e2e-report` never
  // exit, and a queued command holds its slot until it does. `check` is left to project settings
  // because it means lint-only in some repos and the full suite in others.
  ["just", "test"],
  ["just", "test-*"],
  ["just", "test:*"],
  ["just", "e2e"],
  ["just", "ci"],
  ["make", "test"],
  ["make", "test-*"],
  ["make", "test:*"],
  ["make", "e2e"],
  ["make", "ci"],
];

/** Words after which the next word is the program that runs. */
const RUNNERS = new Set([
  "npx",
  "bunx",
  "pnpx",
  "exec",
  "dlx",
  "pnpm",
  "yarn",
  "env",
  "time",
  "nice",
]);

/** `NAME=value`: an env assignment before the program (`CI=1 vitest`, `env CI=1 vitest`). */
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

const SEPARATORS = new Set([";", "&&", "||", "|", "&", "|&", "(", ")", ";;"]);

function simpleCommands(command: string): string[][] {
  const commands: string[][] = [[]];
  for (const line of command.split("\n")) {
    for (const entry of parse(line, (name) => `$${name}`)) {
      if (typeof entry === "string") {
        commands.at(-1)?.push(ASSIGNMENT.test(entry) ? entry : basename(entry));
      } else if ("op" in entry && SEPARATORS.has(entry.op)) {
        commands.push([]);
      }
    }
    commands.push([]);
  }
  return commands.filter((words) => words.length > 0);
}

/** A pattern word ending in `*` matches any word with that prefix (`test:*` matches `test:e2e`). */
function wordMatches(word: string | undefined, pattern: string): boolean {
  if (word === undefined) return false;
  return pattern.endsWith("*") ? word.startsWith(pattern.slice(0, -1)) : word === pattern;
}

function matchesAt(words: readonly string[], start: number, pattern: HeavyCommandPattern): boolean {
  if (!wordMatches(words[start], pattern[0])) return false;
  let next = 1;
  for (let i = start + 1; i < words.length && next < pattern.length; i += 1) {
    const want = pattern[next];
    if (want !== undefined && wordMatches(words[i], want)) next += 1;
  }
  return next === pattern.length;
}

/** The first pattern `command` runs, joined with spaces; undefined when none. */
export function findHeavyCommand(
  command: string,
  patterns: readonly HeavyCommandPattern[] = DEFAULT_HEAVY_COMMANDS,
): string | undefined {
  for (const words of simpleCommands(command)) {
    for (let start = 0; start < words.length; start += 1) {
      const before = words[start - 1] ?? "";
      if (start > 0 && !RUNNERS.has(before) && !ASSIGNMENT.test(before)) continue;
      const found = patterns.find((pattern) => matchesAt(words, start, pattern));
      if (found !== undefined) return found.join(" ");
    }
  }
  return undefined;
}
