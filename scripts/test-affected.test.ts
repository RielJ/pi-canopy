import { describe, expect, it } from "vitest";
import { isFullRunTrigger, isTestFile, planRun, readsFilesFromDisk } from "./test-affected";

describe("isFullRunTrigger", () => {
  it("matches the files sinceLastRun cannot see and the configs Vite records", () => {
    for (const file of [
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      "tsconfig.base.json",
      "packages/server/tsconfig.json",
      "packages/web/tsconfig.app.json",
      "package.json",
      "packages/web/package.json",
      "vitest.config.ts",
      "packages/web/vite.config.ts",
      "vitest.bench.config.ts",
      ".node-version",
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

describe("planRun", () => {
  const alwaysRun = ["scripts/relaunch.test.ts"];

  it("runs the full suite in a checkout that never ran it", () => {
    expect(planRun({ lastRunMs: null, triggers: [], alwaysRun })).toEqual({
      kind: "full",
      reason: "no earlier test-affected run in this checkout",
    });
  });

  it("runs the full suite when a trigger changed after the last run started", () => {
    const plan = planRun({
      lastRunMs: 1_000,
      triggers: [
        { file: "package.json", mtimeMs: 500 },
        { file: "pnpm-lock.yaml", mtimeMs: 1_001 },
      ],
      alwaysRun,
    });
    expect(plan).toEqual({ kind: "full", reason: "changed since the last run: pnpm-lock.yaml" });
  });

  it("names at most three changed triggers", () => {
    const triggers = ["a/package.json", "b/package.json", "c/package.json", "d/package.json"].map(
      (file) => ({ file, mtimeMs: 2_000 }),
    );
    const plan = planRun({ lastRunMs: 1_000, triggers, alwaysRun });
    expect(plan).toEqual({
      kind: "full",
      reason: "changed since the last run: a/package.json, b/package.json, c/package.json, ...",
    });
  });

  it("selects when every trigger is older than the last run", () => {
    expect(
      planRun({
        lastRunMs: 1_000,
        triggers: [{ file: "pnpm-lock.yaml", mtimeMs: 1_000 }],
        alwaysRun,
      }),
    ).toEqual({ kind: "affected", alwaysRun });
  });
});
