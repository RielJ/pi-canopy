/**
 * Warns about feature folders that hold too many files at their top level (AGENTS.md,
 * "Code layout"). Prints one warning per folder and always exits 0: the fix is a judgement
 * call (which sub-feature folders to create), so it never blocks a check. Skips `vendor/`
 * folders: vendored code keeps its upstream layout.
 *
 * Run: `node scripts/check-folder-size.ts [repoRoot]` (or `just folder-size`).
 */
import { readdirSync } from "node:fs";
import path from "node:path";

export const MAX_FILES_PER_FOLDER = 15;

const SOURCE_FILE = /\.tsx?$/;
const TEST_FILE = /\.test\.tsx?$/;
const SKIPPED_DIRS = new Set(["node_modules", "vendor"]);

export type OversizedFolder = { folder: string; count: number };

/**
 * Every folder under `packages/*\/src/features/` with more than the limit of non-test files.
 * `vendor/` and `node_modules/` folders and everything below them are skipped.
 */
export function findOversizedFolders({ root }: { root: string }): OversizedFolder[] {
  const found: OversizedFolder[] = [];
  const packagesDir = path.join(root, "packages");
  for (const pkg of listDirs(packagesDir)) {
    walk(path.join(packagesDir, pkg, "src", "features"));
  }
  return found.sort((a, b) => a.folder.localeCompare(b.folder));

  function walk(dir: string): void {
    const entries = readdirSync(dir, { withFileTypes: true });
    const count = entries.filter(
      (e) => e.isFile() && SOURCE_FILE.test(e.name) && !TEST_FILE.test(e.name),
    ).length;
    if (count > MAX_FILES_PER_FOLDER) {
      found.push({ folder: path.relative(root, dir).split(path.sep).join("/"), count });
    }
    for (const e of entries) {
      if (e.isDirectory() && !SKIPPED_DIRS.has(e.name)) walk(path.join(dir, e.name));
    }
  }
}

export function formatWarning({ folder, count }: OversizedFolder): string {
  return `warning: ${folder} has ${count} non-test .ts/.tsx files (limit ${MAX_FILES_PER_FOLDER}): split ${folder} into sub-feature folders (AGENTS.md)`;
}

function listDirs(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .filter((name) => {
        try {
          readdirSync(path.join(dir, name, "src", "features"));
          return true;
        } catch {
          return false;
        }
      });
  } catch {
    return [];
  }
}

if (import.meta.main) {
  const root = path.resolve(process.argv[2] ?? ".");
  const oversized = findOversizedFolders({ root });
  for (const folder of oversized) process.stderr.write(`${formatWarning(folder)}\n`);
  process.stdout.write(
    `folder-size: ${oversized.length} folder(s) over ${MAX_FILES_PER_FOLDER} files\n`,
  );
}
