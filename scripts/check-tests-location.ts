/**
 * Fails when a `*.test.ts(x)` under `packages/{core,web,shared,host}/src` is not inside a
 * `__tests__/` folder (AGENTS.md, "Code layout"), or when a web `*.test.ts` renders React: those
 * files run in Node without a DOM (`vitest.config.ts`), so it has to be a `*.test.tsx`.
 *
 * Run: `bun scripts/check-tests-location.ts [repoRoot]` (or `just tests-location`).
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const TEST_FILE = /\.test\.tsx?$/;
const CHECKED_PACKAGES = ["core", "web", "shared", "host"];
const DOM_LIBRARY = "@testing-library/react";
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

/** Repo-relative paths of every web `*.test.ts` that needs a DOM. */
export function findDomlessTests({ root }: { root: string }): string[] {
  const src = path.join("packages", "web", "src");
  return readdirSafe(path.join(root, src), true)
    .filter((e) => e.isFile() && e.name.endsWith(".test.ts"))
    .map((e) => path.relative(root, path.join(e.parentPath, e.name)).split(path.sep).join("/"))
    .filter((file) => readFileSync(path.join(root, file), "utf8").includes(DOM_LIBRARY))
    .sort();
}

export function formatDomError(file: string): string {
  return `error: ${file} imports ${DOM_LIBRARY}, but a web *.test.ts runs without a DOM. Rename it to ${path.posix.basename(file)}x`;
}

export function formatError(file: string): string {
  const dir = path.posix.dirname(file);
  return `error: ${file} is not in a __tests__/ folder. Move it to ${dir}/__tests__/${path.posix.basename(file)} and fix its relative imports (AGENTS.md, "Code layout")`;
}

function readdirSafe(dir: string, recursive = false) {
  try {
    return readdirSync(dir, { withFileTypes: true, recursive });
  } catch {
    return [];
  }
}

if (import.meta.main) {
  const root = path.resolve(process.argv[2] ?? ".");
  const files = findMisplacedTests({ root });
  const domless = findDomlessTests({ root });
  for (const file of files) process.stderr.write(`${formatError(file)}\n`);
  for (const file of domless) process.stderr.write(`${formatDomError(file)}\n`);
  const count = files.length + domless.length;
  process.stdout.write(`tests-location: ${count} misplaced test file(s)\n`);
  if (count > 0) process.exitCode = 1;
}
