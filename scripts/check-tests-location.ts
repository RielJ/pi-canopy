/**
 * Fails when a `*.test.ts(x)` under `packages/{core,web,shared,host}/src` is not inside a
 * `__tests__/` folder (AGENTS.md, "Code layout"). `packages/server` is exempt: its tests stay
 * next to their files.
 *
 * Run: `node scripts/check-tests-location.ts [repoRoot]` (or `just tests-location`).
 */
import { readdirSync } from "node:fs";
import path from "node:path";

const TEST_FILE = /\.test\.tsx?$/;
const CHECKED_PACKAGES = ["core", "web", "shared", "host"];
const SKIPPED_DIRS = new Set(["node_modules", "dist", "vendor"]);

/** Repo-relative paths of every test file outside a `__tests__/` folder. */
export function findMisplacedTests({ root }: { root: string }): string[] {
  const found: string[] = [];
  for (const pkg of CHECKED_PACKAGES) walk(path.join(root, "packages", pkg, "src"), false);
  return found.sort();

  function walk(dir: string, inTests: boolean): void {
    for (const e of readdirSafe(dir)) {
      if (e.isDirectory()) {
        if (!SKIPPED_DIRS.has(e.name))
          walk(path.join(dir, e.name), inTests || e.name === "__tests__");
      } else if (e.isFile() && TEST_FILE.test(e.name) && !inTests) {
        found.push(path.relative(root, path.join(dir, e.name)).split(path.sep).join("/"));
      }
    }
  }
}

export function formatError(file: string): string {
  const dir = path.posix.dirname(file);
  return `error: ${file} is not in a __tests__/ folder. Move it to ${dir}/__tests__/${path.posix.basename(file)} and fix its relative imports (AGENTS.md, "Code layout")`;
}

function readdirSafe(dir: string) {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

if (import.meta.main) {
  const files = findMisplacedTests({ root: path.resolve(process.argv[2] ?? ".") });
  for (const file of files) process.stderr.write(`${formatError(file)}\n`);
  process.stdout.write(`tests-location: ${files.length} misplaced test file(s)\n`);
  if (files.length > 0) process.exitCode = 1;
}
