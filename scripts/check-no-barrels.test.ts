import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findIndexFiles } from "./check-no-barrels";

const tempRoots: string[] = [];

afterEach(() => {
  for (const dir of tempRoots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function touch(root: string, file: string): void {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), "");
}

describe("findIndexFiles", () => {
  it("finds index.ts and index.tsx at any depth under packages/*/src", () => {
    const root = mkdtempSync(path.join(tmpdir(), "no-barrels-"));
    tempRoots.push(root);
    touch(root, "packages/web/src/lib/api/index.ts");
    touch(root, "packages/server/src/features/threads/index.tsx");
    touch(root, "packages/web/src/lib/api/client.ts");
    touch(root, "packages/web/src/features/chat/index-page.tsx");

    expect(findIndexFiles({ root })).toEqual([
      "packages/server/src/features/threads/index.tsx",
      "packages/web/src/lib/api/index.ts",
    ]);
  });

  it("skips node_modules, dist and vendor, and files outside src", () => {
    const root = mkdtempSync(path.join(tmpdir(), "no-barrels-"));
    tempRoots.push(root);
    touch(root, "packages/web/src/node_modules/x/index.ts");
    touch(root, "packages/web/src/dist/index.ts");
    touch(root, "packages/server/src/features/ce/vendor/cm/index.ts");
    touch(root, "packages/web/index.ts");

    expect(findIndexFiles({ root })).toEqual([]);
  });
});
