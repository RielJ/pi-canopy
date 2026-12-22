/**
 * Fails when a package source tree has an `index.ts` or `index.tsx` (AGENTS.md, "Code
 * layout": no barrel files). The lint rule `oxc/no-barrel-file` catches `export *`, but not an
 * index file that re-exports by name, so this check looks for the file itself.
 *
 * Run: `bun scripts/check-no-barrels.ts [repoRoot]` (or `just no-barrels`).
 */
import { readdirSync } from "node:fs";
import path from "node:path";

const INDEX_FILE = /^index\.tsx?$/;
const SKIPPED_DIRS = new Set(["node_modules", "dist", "vendor"]);

/** Repo-relative paths of every `index.ts(x)` under `packages/*\/src/`. */
export function findIndexFiles({ root }: { root: string }): string[] {
  const found: string[] = [];
  const packagesDir = path.join(root, "packages");
  for (const pkg of readdirSafe(packagesDir)) {
    if (pkg.isDirectory()) walk(path.join(packagesDir, pkg.name, "src"));
  }
  return found.sort();

  function walk(dir: string): void {
    for (const e of readdirSafe(dir)) {
      if (e.isDirectory() && !SKIPPED_DIRS.has(e.name)) walk(path.join(dir, e.name));
      else if (e.isFile() && INDEX_FILE.test(e.name)) {
        found.push(path.relative(root, path.join(dir, e.name)).split(path.sep).join("/"));
      }
    }
  }
}

export function formatError(file: string): string {
  return `error: ${file} is a barrel file. Delete it and import the file that defines each symbol (AGENTS.md, "Code layout")`;
}

function readdirSafe(dir: string) {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

if (import.meta.main) {
  const files = findIndexFiles({ root: path.resolve(process.argv[2] ?? ".") });
  for (const file of files) process.stderr.write(`${formatError(file)}\n`);
  process.stdout.write(`no-barrels: ${files.length} index file(s)\n`);
  if (files.length > 0) process.exitCode = 1;
}
