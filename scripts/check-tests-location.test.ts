import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  findDomlessTests,
  findMisplacedTests,
  formatDomError,
  formatError,
} from "./check-tests-location";

const tempRoots: string[] = [];

afterEach(() => {
  for (const dir of tempRoots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeRoot(files: string[]): string {
  const root = mkdtempSync(path.join(tmpdir(), "tests-location-"));
  tempRoots.push(root);
  for (const file of files) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), "");
  }
  return root;
}

describe("findMisplacedTests", () => {
  it("finds test files outside __tests__ in core, web, shared and host", () => {
    const root = makeRoot([
      "packages/web/src/features/chat/rows.test.ts",
      "packages/web/src/lib/a.test.tsx",
      "packages/shared/src/threads/x.test.ts",
      "packages/host/src/features/protocol/y.test.ts",
      "packages/core/src/z.test.ts",
    ]);
    expect(findMisplacedTests({ root })).toEqual([
      "packages/core/src/z.test.ts",
      "packages/host/src/features/protocol/y.test.ts",
      "packages/shared/src/threads/x.test.ts",
      "packages/web/src/features/chat/rows.test.ts",
      "packages/web/src/lib/a.test.tsx",
    ]);
  });

  it("accepts tests inside __tests__ at any depth, and non-test files beside code", () => {
    const root = makeRoot([
      "packages/web/src/features/chat/__tests__/rows.test.ts",
      "packages/web/src/features/chat/__tests__/nested/deep.test.tsx",
      "packages/web/src/features/chat/rows.ts",
      "packages/web/src/features/chat/test-helpers.ts",
    ]);
    expect(findMisplacedTests({ root })).toEqual([]);
  });

  it("ignores node_modules", () => {
    const root = makeRoot(["packages/web/src/node_modules/x/a.test.ts"]);
    expect(findMisplacedTests({ root })).toEqual([]);
  });
});

describe("findDomlessTests", () => {
  it("finds a web .test.ts that renders React, and names the fix", () => {
    const files = ["ahead.test.ts", "pure.test.ts", "view.test.tsx"].map(
      (name) => `packages/web/src/features/panes/__tests__/${name}`,
    );
    const [ahead = "", , view = ""] = files;
    const root = makeRoot(files);
    for (const file of [ahead, view]) {
      writeFileSync(path.join(root, file), 'import { renderHook } from "@testing-library/react";');
    }
    expect(findDomlessTests({ root })).toEqual([ahead]);
    expect(formatDomError(ahead)).toContain("Rename it to ahead.test.tsx");
  });
});

describe("formatError", () => {
  it("names the fix", () => {
    expect(formatError("packages/web/src/lib/a.test.ts")).toContain(
      "Move it to packages/web/src/lib/__tests__/a.test.ts",
    );
  });
});
