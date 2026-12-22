import { describe, expect, it } from "vitest";
import {
  isFullRunTrigger,
  isTestFile,
  lockfileScopes,
  planRun,
  readsFilesFromDisk,
  scopeOf,
  type Stamp,
  workspaceDependents,
} from "./test-affected";

describe("isFullRunTrigger", () => {
  it("matches the files sinceLastRun cannot see and the configs Vite records", () => {
    for (const file of [
      "bun.lock",
      "bunfig.toml",
      "patches/@scope__pkg@1.0.0.patch",
      "tsconfig.base.json",
      "packages/server/tsconfig.json",
      "packages/web/tsconfig.app.json",
      "package.json",
      "packages/web/package.json",
      "vitest.config.ts",
      "packages/web/vite.config.ts",
      "vitest.bench.config.ts",
    ]) {
      expect({ file, trigger: isFullRunTrigger(file) }).toEqual({ file, trigger: true });
    }
  });

  it("leaves source, tests and lookalikes to the import graph", () => {
    for (const file of [
      "packages/server/src/app/create-app.ts",
      "packages/web/src/lib/utils.test.ts",
      "docs/package.json.md",
      "packages/web/src/tsconfig-notes.ts",
      "packages/server/src/vite-plugin.ts",
    ]) {
      expect({ file, trigger: isFullRunTrigger(file) }).toEqual({ file, trigger: false });
    }
  });
});

describe("readsFilesFromDisk", () => {
  it("is true for a test that reads files located next to itself", () => {
    expect(
      readsFilesFromDisk(
        'const css = readFileSync(join(import.meta.dirname, "../app/index.css"), "utf8");',
      ),
    ).toBe(true);
    expect(
      readsFilesFromDisk("readdirSync(new URL('.', import.meta.url), { recursive: true })"),
    ).toBe(true);
  });

  it("is false for a test that only reads temp files or only resolves its own path", () => {
    expect(readsFilesFromDisk('readFileSync(join(tmpdir(), "x.json"), "utf8")')).toBe(false);
    expect(readsFilesFromDisk("const here = import.meta.dirname;")).toBe(false);
  });
});

describe("isTestFile", () => {
  it("takes unit tests and leaves benchmarks to just bench", () => {
    expect(isTestFile("packages/web/src/a.test.tsx")).toBe(true);
    expect(isTestFile("scripts/relaunch.test.ts")).toBe(true);
    expect(isTestFile("packages/server/src/a.bench.test.ts")).toBe(false);
    expect(isTestFile("packages/server/src/a.ts")).toBe(false);
  });
});

describe("scopeOf", () => {
  it("scopes a package's own configs to that package", () => {
    expect(scopeOf("packages/host/package.json")).toEqual({ kind: "packages", packages: ["host"] });
    expect(scopeOf("packages/web/vite.config.ts")).toEqual({ kind: "packages", packages: ["web"] });
    expect(scopeOf("packages/server/src/features/x/fixtures/pkg/package.json")).toEqual({
      kind: "packages",
      packages: ["server"],
    });
    expect(scopeOf("scripts/tsconfig.json")).toEqual({ kind: "packages", packages: ["scripts"] });
  });

  it("runs everything for root configs and unknown packages", () => {
    for (const file of [
      "tsconfig.base.json",
      "vitest.config.ts",
      "package.json",
      "bunfig.toml",
      "packages/new/package.json",
    ]) {
      expect({ file, scope: scopeOf(file) }).toEqual({ file, scope: { kind: "full" } });
    }
  });
});

describe("planRun", () => {
  const alwaysRun = ["scripts/relaunch.test.ts"];
  const dependents = { shared: ["host", "server", "web"] };
  const base: Stamp = {
    startedAt: 1,
    triggers: {
      "package.json": "a",
      "bun.lock": "l1",
      "packages/host/package.json": "h1",
      "packages/shared/package.json": "s1",
    },
    lockfile: {
      env: "e",
      "importer:.": "r",
      "importer:packages/host": "h",
      "importer:packages/shared": "s",
    },
  };
  const plan = (current: Partial<Pick<Stamp, "triggers" | "lockfile">>) =>
    planRun({
      previous: base,
      current: {
        triggers: current.triggers ?? base.triggers,
        lockfile: current.lockfile ?? base.lockfile,
      },
      dependents,
      alwaysRun,
    });

  it("runs the full suite in a checkout that never ran it", () => {
    expect(planRun({ previous: null, current: base, dependents, alwaysRun })).toEqual({
      kind: "full",
      reason: "no earlier test-affected run in this checkout",
    });
  });

  it("runs no whole project when every trigger has the same bytes (touch, no-op install)", () => {
    expect(plan({})).toEqual({ kind: "affected", projects: [], reasons: [], alwaysRun });
  });

  it("runs only the package whose package.json changed", () => {
    expect(plan({ triggers: { ...base.triggers, "packages/host/package.json": "h2" } })).toEqual({
      kind: "affected",
      projects: ["host"],
      reasons: ["packages/host/package.json"],
      alwaysRun,
    });
  });

  it("adds the packages that run a changed package's source", () => {
    const result = plan({ triggers: { ...base.triggers, "packages/shared/package.json": "s2" } });
    // The old server is frozen for the rewrite, so it has no test projects.
    expect(result).toMatchObject({ projects: ["host", "shared", "web-dom", "web-unit"] });
  });

  it("scopes a lockfile change to the importers whose closure changed", () => {
    const result = plan({
      triggers: { ...base.triggers, "bun.lock": "l2" },
      lockfile: { ...base.lockfile, "importer:packages/host": "h2" },
    });
    expect(result).toEqual({
      kind: "affected",
      projects: ["host"],
      reasons: ["bun.lock (host)"],
      alwaysRun,
    });
  });

  it("runs the full suite for a root config, the root importer or the lockfile's own part", () => {
    expect(plan({ triggers: { ...base.triggers, "package.json": "b" } })).toEqual({
      kind: "full",
      reason: "changed since the last run: package.json",
    });
    const lock = { ...base.triggers, "bun.lock": "l2" };
    expect(plan({ triggers: lock, lockfile: { ...base.lockfile, "importer:.": "r2" } })).toEqual({
      kind: "full",
      reason: "changed since the last run: bun.lock (importer:.)",
    });
    expect(plan({ triggers: lock, lockfile: { ...base.lockfile, env: "e2" } })).toMatchObject({
      kind: "full",
    });
  });

  it("treats a new or deleted trigger as changed", () => {
    expect(
      plan({ triggers: { ...base.triggers, "packages/web/tsconfig.json": "w" } }),
    ).toMatchObject({
      projects: ["web-dom", "web-unit"],
    });
    const { "packages/host/package.json": _gone, ...rest } = base.triggers;
    expect(plan({ triggers: rest })).toMatchObject({ projects: ["host"] });
  });
});

/** A `bun.lock`: comments and trailing commas allowed. `hostZod` gives host its own zod. */
function lockfile(opts: {
  semver: string;
  zodDep: string;
  hostZod?: string;
  patch?: string;
}): string {
  const nested = opts.hostZod
    ? `"@pi-canopy/host/zod": ["zod@${opts.hostZod}", "", {}, "sha512-n"],`
    : "";
  const patched = opts.patch
    ? `"patchedDependencies": { "semver@${opts.semver}": "patches/${opts.patch}.patch" },`
    : "";
  return `{
  "lockfileVersion": 2,
  "workspaces": {
    "": { "name": "pi-canopy", "devDependencies": { "vitest": "5.1.1" } },
    "packages/shared": { "name": "@pi-canopy/shared", "dependencies": { "zod": "^4" } },
    "packages/server": {
      "name": "@pi-canopy/server",
      "dependencies": { "@pi-canopy/shared": "workspace:*" },
    },
    "packages/host": {
      "name": "@pi-canopy/host",
      "dependencies": { "semver": "^7", "zod": "^4" },
    },
  },
  ${patched}
  "packages": {
    "@pi-canopy/shared": ["@pi-canopy/shared@workspace:packages/shared"],
    ${nested}
    "semver": ["semver@${opts.semver}", "", {}, "sha512-x"],
    "vitest": ["vitest@5.1.1", "", {}, "sha512-v"],
    "zod": ["zod@4.6.7", "", { "dependencies": { "zod-dep": "^1" } }, "sha512-z"],
    "zod-dep": ["zod-dep@${opts.zodDep}", "", {}, "sha512-d"],
  },
}`;
}

describe("lockfileScopes", () => {
  const before = lockfileScopes(lockfile({ semver: "7.8.6", zodDep: "1.0.0" }));

  it("hashes each workspace package and the lockfile's own part", () => {
    expect(Object.keys(before).sort()).toEqual([
      "env",
      "importer:.",
      "importer:packages/host",
      "importer:packages/server",
      "importer:packages/shared",
    ]);
  });

  it("changes only the package whose direct dependency moved", () => {
    const after = lockfileScopes(lockfile({ semver: "7.8.7", zodDep: "1.0.0" }));
    expect(changed(before, after)).toEqual(["importer:packages/host"]);
  });

  it("follows transitive dependencies and workspace packages", () => {
    const after = lockfileScopes(lockfile({ semver: "7.8.6", zodDep: "1.0.1" }));
    expect(changed(before, after)).toEqual([
      "importer:packages/host",
      "importer:packages/server",
      "importer:packages/shared",
    ]);
  });

  it("uses a package's own version of a dependency before the shared one", () => {
    const own = lockfileScopes(lockfile({ semver: "7.8.6", zodDep: "1.0.0", hostZod: "3.1.0" }));
    expect(changed(before, own)).toEqual(["importer:packages/host"]);
    const moved = lockfileScopes(lockfile({ semver: "7.8.6", zodDep: "1.0.1", hostZod: "3.1.0" }));
    expect(changed(own, moved)).toEqual(["importer:packages/server", "importer:packages/shared"]);
  });

  it("puts a new patch in env", () => {
    const after = lockfileScopes(lockfile({ semver: "7.8.6", zodDep: "1.0.0", patch: "abc" }));
    expect(changed(before, after)).toEqual(["env"]);
  });
});

function changed(a: Record<string, string>, b: Record<string, string>): string[] {
  return Object.keys({ ...a, ...b })
    .filter((key) => a[key] !== b[key])
    .sort();
}

describe("workspaceDependents", () => {
  it("maps a package to the workspace packages that depend on it", () => {
    expect(
      workspaceDependents({
        shared: { name: "@pi-canopy/shared" },
        server: {
          name: "@pi-canopy/server",
          dependencies: { "@pi-canopy/shared": "workspace:*", "@pi-canopy/host": "workspace:*" },
        },
        host: {
          name: "@pi-canopy/host",
          dependencies: { "@pi-canopy/shared": "workspace:*", zod: "^4" },
        },
        web: { name: "@pi-canopy/web", devDependencies: { "@pi-canopy/shared": "workspace:*" } },
      }),
    ).toEqual({ shared: ["host", "server", "web"], host: ["server"] });
  });
});
