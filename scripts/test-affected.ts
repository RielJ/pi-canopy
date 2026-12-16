/**
 * The test run for a slice commit: the tests whose imports changed since their last run, plus the
 * tests no import graph can see, plus whole packages for config changes the import graph misses.
 * The full suite still runs once per merge batch (`just ci`).
 *
 * Built on `vitest run --sinceLastRun` (Vitest records each test file's imports and when it last
 * ran; a deleted import or a test file that never ran counts as changed, and a fresh checkout with
 * no cache runs everything). Measured blind spots on Vitest 5.1, each selecting 0 tests:
 * - `pnpm-lock.yaml`, `package.json` and `tsconfig*.json` (path aliases) are never recorded
 *   imports. A change to one runs whole packages here, not the whole suite (see `scopeOf`):
 *   - a package's own `package.json`, `tsconfig*.json` or Vite config: that package and the
 *     packages that depend on it;
 *   - `pnpm-lock.yaml`: the packages whose resolved dependency closure changed
 *     (`lockfileScopes`); adding a dependency to `packages/host` no longer reruns `web`;
 *   - root configs (`tsconfig.base.json`, the root `vitest.config.ts`, `pnpm-workspace.yaml`,
 *     the root importer of the lockfile, `.node-version`): the full suite.
 * - A file a test reads from disk instead of importing (`index.css`, `relaunch.sh`, a source tree
 *   it scans). Those tests always run (`readsFilesFromDisk`); together they take about a second.
 *
 * Trigger files are compared by content hash with the last finished run, so a `touch`, a checkout
 * that restores the same bytes, or a no-op `pnpm install` runs nothing extra.
 *
 * Run: `node scripts/test-affected.ts` (or `just test-affected`).
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseAllDocuments } from "yaml";

/** Paths whose change can break tests that never import them. */
const TRIGGERS: readonly RegExp[] = [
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
  return TRIGGERS.some((pattern) => pattern.test(file));
}

/** The vitest projects (root `vitest.config.ts`) that hold each package's tests. */
export const PROJECTS_BY_PACKAGE: Readonly<Record<string, readonly string[]>> = {
  shared: ["shared"],
  server: [], // frozen for the rewrite: not tested
  host: ["host"],
  web: ["web-unit", "web-dom"],
};

/** What a changed trigger can break: everything, or the tests of some packages. */
export type Scope =
  | { readonly kind: "full" }
  | { readonly kind: "packages"; readonly packages: readonly string[] };

/**
 * `packages/<name>/…` → that package; `scripts/tsconfig.json` → the scripts' own tests; anything
 * else (root configs) → the full suite. `pnpm-lock.yaml` is scoped by `lockfileScopes` instead.
 */
export function scopeOf(file: string): Scope {
  const inPackage = /^packages\/([^/]+)\//.exec(file);
  if (inPackage?.[1] !== undefined && inPackage[1] in PROJECTS_BY_PACKAGE) {
    return { kind: "packages", packages: [inPackage[1]] };
  }
  if (file.startsWith("scripts/")) return { kind: "packages", packages: ["scripts"] };
  return { kind: "full" };
}

/**
 * One hash per lockfile scope: `importer:<path>` for each workspace package's resolved dependency
 * closure (following `link:` into other workspace packages, whose source it runs), and `env` for
 * everything else (pnpm's own version, settings). Comparing two runs' maps shows which packages'
 * installed dependencies changed.
 */
export function lockfileScopes(lockfileText: string): Record<string, string> {
  const documents = parseAllDocuments(lockfileText).map((doc) => asRecord(doc.toJS()));
  // The last document with workspace importers is the project's; earlier ones are pnpm's own.
  const mainIndex = documents.findLastIndex(
    (doc) => Object.keys(asRecord(doc.importers)).length > 1,
  );
  const main = documents[mainIndex] ?? {};
  const importers = asRecord(main.importers);
  const snapshots = asRecord(main.snapshots);
  const packages = asRecord(main.packages);

  // `patchedDependencies` is left out: a patch already changes the snapshot keys
  // (`(patch_hash=…)`) of exactly the importers that use the patched package.
  const {
    importers: _i,
    snapshots: _s,
    packages: _p,
    patchedDependencies: _patched,
    ...mainRest
  } = main;
  const env = documents.filter((_, index) => index !== mainIndex);
  const scopes: Record<string, string> = { env: hash(JSON.stringify([env, mainRest])) };

  for (const importer of Object.keys(importers)) {
    const seen = new Set<string>();
    const visitedImporters = new Set<string>();
    const queue: string[] = [];
    const addImporter = (name: string) => {
      if (visitedImporters.has(name)) return;
      visitedImporters.add(name);
      for (const [dep, version] of importerDependencies(asRecord(importers[name]))) {
        if (version.startsWith("link:"))
          addImporter(path.posix.normalize(path.posix.join(name, version.slice(5))));
        else queue.push(`${dep}@${version}`);
      }
    };
    addImporter(importer);
    while (queue.length > 0) {
      const key = queue.pop();
      if (key === undefined || seen.has(key)) continue;
      seen.add(key);
      for (const [dep, version] of snapshotDependencies(asRecord(snapshots[key])))
        queue.push(`${dep}@${version}`);
    }
    const closure = [...seen].sort().map((key) => [key, snapshots[key], packages[baseKey(key)]]);
    const ownSpecs = [...visitedImporters].sort().map((name) => [name, importers[name]]);
    scopes[`importer:${importer}`] = hash(JSON.stringify([ownSpecs, closure]));
  }
  return scopes;
}

/** `name@1.0.0(peer@2)` → `name@1.0.0`: the `packages:` key, without peer and patch suffixes. */
function baseKey(snapshotKey: string): string {
  const paren = snapshotKey.indexOf("(");
  return paren === -1 ? snapshotKey : snapshotKey.slice(0, paren);
}

function importerDependencies(importer: Record<string, unknown>): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const field of ["dependencies", "devDependencies", "optionalDependencies"]) {
    for (const [name, spec] of Object.entries(asRecord(importer[field]))) {
      const version = asRecord(spec).version;
      if (typeof version === "string") out.push([name, version]);
    }
  }
  return out;
}

function snapshotDependencies(snapshot: Record<string, unknown>): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const field of ["dependencies", "optionalDependencies"]) {
    for (const [name, version] of Object.entries(asRecord(snapshot[field]))) {
      if (typeof version === "string") out.push([name, version]);
    }
  }
  return out;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value));
}

function hash(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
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

/** What the last finished run saw: trigger file hashes and lockfile scope hashes. */
export interface Stamp {
  readonly startedAt: number;
  readonly triggers: Readonly<Record<string, string>>;
  readonly lockfile: Readonly<Record<string, string>>;
}

export type RunPlan =
  | { readonly kind: "full"; readonly reason: string }
  | {
      readonly kind: "affected";
      /** Vitest projects to run whole (config changes the import graph cannot see), sorted. */
      readonly projects: readonly string[];
      readonly reasons: readonly string[];
      readonly alwaysRun: readonly string[];
    };

/**
 * `previous`: the last finished run's stamp, or null. `current`: the same hashes now.
 * `dependents`: workspace package → packages that import it (their tests run its source).
 */
export function planRun(input: {
  readonly previous: Stamp | null;
  readonly current: Pick<Stamp, "triggers" | "lockfile">;
  readonly dependents: Readonly<Record<string, readonly string[]>>;
  readonly alwaysRun: readonly string[];
}): RunPlan {
  const { previous, current } = input;
  if (previous === null)
    return { kind: "full", reason: "no earlier test-affected run in this checkout" };

  const packages = new Set<string>();
  const reasons: string[] = [];
  const full: string[] = [];
  const changedFiles = Object.keys({ ...previous.triggers, ...current.triggers })
    .filter((file) => previous.triggers[file] !== current.triggers[file])
    .sort();
  for (const file of changedFiles) {
    if (file === "pnpm-lock.yaml") continue;
    const scope = scopeOf(file);
    if (scope.kind === "full") full.push(file);
    else {
      for (const name of scope.packages) packages.add(name);
      reasons.push(file);
    }
  }
  if (changedFiles.includes("pnpm-lock.yaml")) {
    const changedScopes = Object.keys({ ...previous.lockfile, ...current.lockfile })
      .filter((key) => previous.lockfile[key] !== current.lockfile[key])
      .sort();
    for (const key of changedScopes) {
      const name = /^importer:packages\/([^/]+)$/.exec(key)?.[1];
      if (name !== undefined && name in PROJECTS_BY_PACKAGE) {
        packages.add(name);
        reasons.push(`pnpm-lock.yaml (${name})`);
      } else {
        full.push(`pnpm-lock.yaml (${key})`);
      }
    }
  }
  if (full.length > 0) {
    const shown = full.slice(0, 3).join(", ") + (full.length > 3 ? ", ..." : "");
    return { kind: "full", reason: `changed since the last run: ${shown}` };
  }

  const withDependents = new Set<string>();
  const visit = (name: string) => {
    if (withDependents.has(name)) return;
    withDependents.add(name);
    for (const dependent of input.dependents[name] ?? []) visit(dependent);
  };
  for (const name of packages) visit(name);
  const projects = [...withDependents]
    .flatMap((name) => PROJECTS_BY_PACKAGE[name] ?? [name])
    .sort();
  return { kind: "affected", projects, reasons, alwaysRun: input.alwaysRun };
}

/** Workspace package → the workspace packages that list it in their `package.json`. */
export function workspaceDependents(
  manifests: Readonly<Record<string, unknown>>,
): Record<string, string[]> {
  const nameToDir = new Map<string, string>();
  for (const [dir, manifest] of Object.entries(manifests)) {
    const name = asRecord(manifest).name;
    if (typeof name === "string") nameToDir.set(name, dir);
  }
  const dependents: Record<string, string[]> = {};
  for (const [dir, manifest] of Object.entries(manifests)) {
    const record = asRecord(manifest);
    for (const field of ["dependencies", "devDependencies", "peerDependencies"]) {
      for (const dep of Object.keys(asRecord(record[field]))) {
        const depDir = nameToDir.get(dep);
        if (depDir !== undefined && depDir !== dir) (dependents[depDir] ??= []).push(dir);
      }
    }
  }
  for (const list of Object.values(dependents)) list.sort();
  return dependents;
}

function readStamp(stampPath: string): Stamp | null {
  try {
    const value = asRecord(JSON.parse(readFileSync(stampPath, "utf8")));
    // A stamp from before content hashes has no `triggers`: treat it as no earlier run.
    if (typeof value.startedAt !== "number" || !("triggers" in value)) return null;
    return {
      startedAt: value.startedAt,
      triggers: stringRecord(value.triggers),
      lockfile: stringRecord(value.lockfile),
    };
  } catch {
    return null;
  }
}

function stringRecord(value: unknown): Record<string, string> {
  return Object.fromEntries(
    Object.entries(asRecord(value)).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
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

function readIfPresent(file: string): string | null {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null; // listed by git but deleted in the working tree
  }
}

function exists(file: string): boolean {
  try {
    statSync(file);
    return true;
  } catch {
    return false;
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
  const triggers: Record<string, string> = {};
  for (const file of files.filter(isFullRunTrigger)) {
    const text = readIfPresent(path.join(root, file));
    if (text !== null) triggers[file] = hash(text);
  }
  const previous = readStamp(stampPath);
  const lockText = readIfPresent(path.join(root, "pnpm-lock.yaml"));
  // Parse the lockfile (~0.3 s) only when its bytes changed; otherwise carry the scopes forward.
  const lockfile =
    previous !== null && previous.triggers["pnpm-lock.yaml"] === triggers["pnpm-lock.yaml"]
      ? previous.lockfile
      : lockText === null
        ? {}
        : lockfileScopes(lockText);
  const manifests: Record<string, unknown> = {};
  for (const dir of Object.keys(PROJECTS_BY_PACKAGE)) {
    const text = readIfPresent(path.join(root, "packages", dir, "package.json"));
    if (text !== null) manifests[dir] = JSON.parse(text);
  }
  const alwaysRun = files
    .filter(isTestFile)
    .filter((file) => !file.split("/").includes("node_modules"))
    .filter((file) => {
      const full = path.join(root, file);
      return exists(full) && readsFilesFromDisk(readFileSync(full, "utf8"));
    })
    .sort();
  const plan = planRun({
    previous,
    current: { triggers, lockfile },
    dependents: workspaceDependents(manifests),
    alwaysRun,
  });
  const startedAt = Date.now();

  const codes: (number | null)[] = [];
  if (plan.kind === "full") {
    process.stdout.write(`test-affected: full suite (${plan.reason})\n`);
    // Every file, recording imports so the next selected run starts from this one.
    // (`--sinceLastRun --changed=false` still selects: Vitest 5.1 ignores the override.)
    codes.push(vitest(root, ["--experimental.recordDependencies"]));
  } else {
    if (plan.projects.length > 0) {
      process.stdout.write(
        `test-affected: whole projects ${plan.projects.join(", ")} (changed: ${plan.reasons.join(", ")})\n`,
      );
      // Runs first and records imports, so `--sinceLastRun` below skips these files.
      codes.push(
        vitest(root, [
          "--experimental.recordDependencies",
          ...plan.projects.flatMap((p) => ["--project", p]),
        ]),
      );
    }
    process.stdout.write(
      `test-affected: tests whose imports changed since their last run, plus ${plan.alwaysRun.length} ` +
        "that read files they don't import. The full suite runs per merge batch (just ci).\n",
    );
    codes.push(vitest(root, ["--sinceLastRun"]));
    if (plan.alwaysRun.length > 0) codes.push(vitest(root, [...plan.alwaysRun]));
  }

  // Record the hashes only after a run that finished, so a killed run is redone.
  if (codes.every((code) => code !== null)) {
    mkdirSync(path.dirname(stampPath), { recursive: true });
    const stamp: Stamp = { startedAt, triggers, lockfile };
    writeFileSync(stampPath, `${JSON.stringify(stamp)}\n`);
  }
  return codes.reduce<number>(
    (worst, code) => (code === 0 ? worst : Math.max(worst, code ?? 1)),
    0,
  );
}

if (import.meta.main) {
  process.exitCode = main();
}
