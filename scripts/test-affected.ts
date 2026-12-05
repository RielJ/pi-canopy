/**
 * The test run for a slice commit: the tests whose imports changed since their last run, plus the
 * tests no import graph can see, with a full-suite fallback for the changes selection misses. The
 * full suite still runs once per merge batch (`just ci`).
 *
 * Built on `vitest run --sinceLastRun` (Vitest records each test file's imports and when it last
 * ran; a deleted import or a test file that never ran counts as changed, and a fresh checkout with
 * no cache runs everything). Measured blind spots on Vitest 5.1, each selecting 0 tests:
 * - `pnpm-lock.yaml` and `tsconfig*.json` (path aliases) are never recorded imports, so a change to
 *   one runs the full suite here.
 * - A file a test reads from disk instead of importing (`index.css`, `relaunch.sh`, a source tree
 *   it scans). Those tests always run (`readsFilesFromDisk`); together they take about a second.
 *
 * Run: `node scripts/test-affected.ts` (or `just test-affected`).
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

/** Paths whose change can break tests that never import them. */
const FULL_RUN_TRIGGERS: readonly RegExp[] = [
  /^pnpm-lock\.yaml$/,
  /^pnpm-workspace\.yaml$/,
  /^\.npmrc$/,
  /^\.node-version$/,
  /^\.nvmrc$/,
  /(^|\/)tsconfig[\w.-]*\.json$/,
  /(^|\/)package\.json$/,
  /(^|\/)vite(st)?(\.[\w-]+)?\.config\.[cm]?[jt]s$/,
];

export function isFullRunTrigger(file: string): boolean {
  return FULL_RUN_TRIGGERS.some((pattern) => pattern.test(file));
}

/** A test that locates files next to itself and reads them: its inputs are not in its imports. */
export function readsFilesFromDisk(source: string): boolean {
  return (
    /import\.meta\.(dirname|url)/.test(source) &&
    /\b(readFileSync|readdirSync|readFile|readdir|createReadStream|globSync|glob|opendir)\(/.test(
      source,
    )
  );
}

export function isTestFile(file: string): boolean {
  return /\.test\.tsx?$/.test(file) && !/\.bench\.test\.tsx?$/.test(file);
}

export type RunPlan =
  | { readonly kind: "full"; readonly reason: string }
  | { readonly kind: "affected"; readonly alwaysRun: readonly string[] };

/**
 * `lastRunMs`: when the previous `test-affected` run started, or null when it never ran here.
 * `triggers`: the trigger files that exist, with their modification times.
 */
export function planRun(input: {
  readonly lastRunMs: number | null;
  readonly triggers: readonly { readonly file: string; readonly mtimeMs: number }[];
  readonly alwaysRun: readonly string[];
}): RunPlan {
  if (input.lastRunMs === null) {
    return { kind: "full", reason: "no earlier test-affected run in this checkout" };
  }
  const lastRunMs = input.lastRunMs;
  const changed = input.triggers.filter((trigger) => trigger.mtimeMs > lastRunMs);
  if (changed.length > 0) {
    const names = changed.map((trigger) => trigger.file);
    const shown = names.slice(0, 3).join(", ") + (names.length > 3 ? ", ..." : "");
    return { kind: "full", reason: `changed since the last run: ${shown}` };
  }
  return { kind: "affected", alwaysRun: input.alwaysRun };
}

function readLastRun(stampPath: string): number | null {
  try {
    const value: unknown = JSON.parse(readFileSync(stampPath, "utf8"));
    if (typeof value !== "object" || value === null || !("startedAt" in value)) return null;
    return typeof value.startedAt === "number" ? value.startedAt : null;
  } catch {
    return null;
  }
}

function repoFiles(root: string): string[] {
  const listed = spawnSync("git", ["ls-files", "-co", "--exclude-standard", "-z"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (listed.status !== 0) throw new Error(`git ls-files failed: ${listed.stderr}`);
  return listed.stdout.split("\0").filter((file) => file.length > 0);
}

function mtimeOf(file: string): number | null {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return null; // listed by git but deleted in the working tree
  }
}

/** Runs vitest; returns its exit code, or null when it was killed (Ctrl-C, a signal). */
function vitest(root: string, args: readonly string[]): number | null {
  const run = spawnSync("pnpm", ["exec", "vitest", "run", ...args], {
    cwd: root,
    stdio: "inherit",
  });
  return run.status;
}

function main(): number {
  const root = path.join(import.meta.dirname, "..");
  const stampPath = path.join(root, "node_modules", ".vite", "test-affected.json");
  const files = repoFiles(root);
  const triggers = files.filter(isFullRunTrigger).flatMap((file) => {
    const mtimeMs = mtimeOf(path.join(root, file));
    return mtimeMs === null ? [] : [{ file, mtimeMs }];
  });
  const alwaysRun = files
    .filter(isTestFile)
    .filter((file) => !file.split("/").includes("node_modules"))
    .filter((file) => {
      const full = path.join(root, file);
      return mtimeOf(full) !== null && readsFilesFromDisk(readFileSync(full, "utf8"));
    })
    .sort();
  const plan = planRun({ lastRunMs: readLastRun(stampPath), triggers, alwaysRun });
  const startedAt = Date.now();

  let codes: (number | null)[];
  if (plan.kind === "full") {
    process.stdout.write(`test-affected: full suite (${plan.reason})\n`);
    // Every file, recording imports so the next selected run starts from this one.
    // (`--sinceLastRun --changed=false` still selects: Vitest 5.1 ignores the override.)
    codes = [vitest(root, ["--experimental.recordDependencies"])];
  } else {
    process.stdout.write(
      `test-affected: tests whose imports changed since their last run, plus ${plan.alwaysRun.length} ` +
        "that read files they don't import. The full suite runs per merge batch (just ci).\n",
    );
    codes = [vitest(root, ["--sinceLastRun"])];
    if (plan.alwaysRun.length > 0) codes.push(vitest(root, [...plan.alwaysRun]));
  }

  // Record the start time only after a run that finished, so a killed full run is redone.
  if (codes.every((code) => code !== null)) {
    mkdirSync(path.dirname(stampPath), { recursive: true });
    writeFileSync(stampPath, `${JSON.stringify({ startedAt })}\n`);
  }
  return codes.reduce<number>(
    (worst, code) => (code === 0 ? worst : Math.max(worst, code ?? 1)),
    0,
  );
}

if (import.meta.main) {
  process.exitCode = main();
}
