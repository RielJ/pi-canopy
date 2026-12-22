/**
 * Fails when `packages/core/src` imports what the harness-agnostic design keeps out of it
 * (`.pi/plans/harness-agnostic-spec.md`):
 *
 * - MG-2: `@earendil-works/pi-durable`, `@pi-canopy/server`, or a relative path into
 *   `packages/server`, anywhere in core.
 * - AR-1: pi internals (`@pi-canopy/host`, any other `@earendil-works/pi-*`) outside
 *   `features/harness/pi/`, `features/terminal/` and `app/`. The pi adapter itself
 *   (`features/harness/pi/`) counts as a pi internal: the rest of core uses the harness port.
 *
 * A script, not an oxlint override: an override replaces the `no-restricted-imports` patterns of
 * the files it matches, so it would drop the shared rules.
 *
 * Run: `node scripts/check-core-boundaries.ts [repoRoot]` (or `just core-boundaries`).
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const SOURCE_FILE = /\.tsx?$/;
const SKIPPED_DIRS = new Set(["node_modules", "dist", "vendor"]);

/** Folders under `packages/core/src` that may import pi internals (AR-1). */
const PI_ALLOWED_DIRS = ["features/harness/pi/", "features/terminal/", "app/"];

/** Imports the adapter's skill types until they move to the port (F91). Add nothing here. */
const ADAPTER_IMPORT_EXCEPTIONS = new Set(["features/skills/catalog.ts"]);

/**
 * Module specifiers: `from "x"`, side-effect `import "x"`, `import("x")`, `require("x")`. Lines
 * that are only a comment are skipped, so prose that names a package does not fail.
 */
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)(["'])([^"'\n]+)\1/g;

export type Violation = {
  /** Repo-relative path. */
  readonly file: string;
  readonly line: number;
  readonly specifier: string;
  readonly rule: "MG-2" | "AR-1";
  readonly message: string;
};

function isCommentLine(line: string): boolean {
  const trimmed = line.trimStart();
  return trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*");
}

function isDurable(specifier: string): boolean {
  return (
    specifier === "@earendil-works/pi-durable" ||
    specifier.startsWith("@earendil-works/pi-durable/")
  );
}

function isServerPackage(specifier: string): boolean {
  return specifier === "@pi-canopy/server" || specifier.startsWith("@pi-canopy/server/");
}

function isPiInternal(specifier: string): boolean {
  return (
    specifier === "@pi-canopy/host" ||
    specifier.startsWith("@pi-canopy/host/") ||
    specifier.startsWith("@earendil-works/pi-")
  );
}

const PI_ADAPTER_DIR = "features/harness/pi/";

/** True when `specifier` names a file of the pi adapter, by alias or by relative path. */
function isPiAdapter(specifier: string, fileInSrc: string): boolean {
  const target = specifier.startsWith("@/")
    ? specifier.slice("@/".length)
    : specifier.startsWith(".")
      ? path.posix.join(path.posix.dirname(fileInSrc), specifier)
      : undefined;
  return target?.startsWith(PI_ADAPTER_DIR) ?? false;
}

/** What `specifier`, imported by `file` (relative to `packages/core/src`), breaks, if anything. */
function violationOf({
  specifier,
  fileInSrc,
  root,
}: {
  specifier: string;
  fileInSrc: string;
  root: string;
}): Pick<Violation, "rule" | "message"> | undefined {
  if (isDurable(specifier)) {
    return { rule: "MG-2", message: "core never imports @earendil-works/pi-durable" };
  }
  if (isServerPackage(specifier)) {
    return { rule: "MG-2", message: "core never imports packages/server" };
  }
  if (specifier.startsWith(".")) {
    const fromDir = path.dirname(path.join(root, "packages", "core", "src", fileInSrc));
    const target = path.resolve(fromDir, specifier);
    const serverDir = path.join(root, "packages", "server");
    if (target === serverDir || target.startsWith(serverDir + path.sep)) {
      return { rule: "MG-2", message: "core never imports packages/server" };
    }
  }
  if (
    isPiAdapter(specifier, fileInSrc) &&
    !PI_ALLOWED_DIRS.some((dir) => fileInSrc.startsWith(dir)) &&
    !ADAPTER_IMPORT_EXCEPTIONS.has(fileInSrc)
  ) {
    return {
      rule: "AR-1",
      message: "use the harness port, or move shared code to lib/; the pi adapter is private",
    };
  }
  if (isPiInternal(specifier) && !PI_ALLOWED_DIRS.some((dir) => fileInSrc.startsWith(dir))) {
    return {
      rule: "AR-1",
      message: `pi internals are imported only from ${PI_ALLOWED_DIRS.join(", ")}`,
    };
  }
  return undefined;
}

/** Every boundary violation in `packages/core/src`, sorted by file and line. */
export function findBoundaryViolations({ root }: { root: string }): Violation[] {
  const srcDir = path.join(root, "packages", "core", "src");
  const found: Violation[] = [];
  walk(srcDir);
  return found.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);

  function walk(dir: string): void {
    for (const entry of readdirSafe(dir)) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRS.has(entry.name)) walk(full);
      } else if (entry.isFile() && SOURCE_FILE.test(entry.name)) {
        scan(full);
      }
    }
  }

  function scan(file: string): void {
    const fileInSrc = path.relative(srcDir, file).split(path.sep).join("/");
    const lines = readFileSync(file, "utf8").split("\n");
    lines.forEach((text, index) => {
      if (isCommentLine(text)) return;
      for (const match of text.matchAll(SPECIFIER)) {
        const specifier = match[2];
        if (specifier === undefined) continue;
        const violation = violationOf({ specifier, fileInSrc, root });
        if (violation === undefined) continue;
        found.push({
          file: path.relative(root, file).split(path.sep).join("/"),
          line: index + 1,
          specifier,
          ...violation,
        });
      }
    });
  }
}

export function formatViolation(violation: Violation): string {
  return `error: ${violation.file}:${violation.line} imports "${violation.specifier}" (${violation.rule}): ${violation.message}`;
}

function readdirSafe(dir: string) {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

if (import.meta.main) {
  const violations = findBoundaryViolations({ root: path.resolve(process.argv[2] ?? ".") });
  for (const violation of violations) process.stderr.write(`${formatViolation(violation)}\n`);
  process.stdout.write(`core-boundaries: ${violations.length} violation(s)\n`);
  if (violations.length > 0) process.exitCode = 1;
}
