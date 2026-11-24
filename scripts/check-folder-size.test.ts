import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findOversizedFolders, formatWarning } from "./check-folder-size";

const tempRoots: string[] = [];

afterEach(() => {
  for (const dir of tempRoots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeRoot(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "folder-size-"));
  tempRoots.push(dir);
  return dir;
}

function makeFolder(dir: string, files: string[]): void {
  mkdirSync(dir, { recursive: true });
  for (const f of files) writeFileSync(path.join(dir, f), "");
}

const names = (n: number, ext: string): string[] =>
  Array.from({ length: n }, (_, i) => `f${i}${ext}`);

describe("findOversizedFolders", () => {
  it("flags folders over 15 non-test files, at any depth, and ignores tests and other files", () => {
    const root = makeRoot();
    const features = path.join(root, "packages/web/src/features");
    makeFolder(path.join(features, "big"), [...names(10, ".ts"), ...names(6, ".tsx")]);
    makeFolder(path.join(features, "ok"), [
      ...names(15, ".ts"),
      ...names(20, ".test.ts"),
      ...names(5, ".css"),
    ]);
    makeFolder(path.join(features, "ok/nested"), names(16, ".tsx"));
    makeFolder(path.join(root, "packages/web/src/app"), names(30, ".ts"));
    makeFolder(path.join(root, "packages/no-features/src"), names(30, ".ts"));

    expect(findOversizedFolders({ root })).toEqual([
      { folder: "packages/web/src/features/big", count: 16 },
      { folder: "packages/web/src/features/ok/nested", count: 16 },
    ]);
  });

  it("skips vendor folders and everything below them", () => {
    const root = makeRoot();
    const feature = path.join(root, "packages/server/src/features/context-economy");
    makeFolder(path.join(feature, "vendor/condensed-milk"), names(22, ".ts"));
    makeFolder(path.join(feature, "vendor/condensed-milk/deep"), names(16, ".ts"));
    makeFolder(path.join(feature, "vendored"), names(16, ".ts"));

    expect(findOversizedFolders({ root })).toEqual([
      { folder: "packages/server/src/features/context-economy/vendored", count: 16 },
    ]);
  });

  it("names the fix in the warning", () => {
    expect(formatWarning({ folder: "packages/web/src/features/chat", count: 26 })).toBe(
      "warning: packages/web/src/features/chat has 26 non-test .ts/.tsx files (limit 15): split packages/web/src/features/chat into sub-feature folders (AGENTS.md)",
    );
  });
});
