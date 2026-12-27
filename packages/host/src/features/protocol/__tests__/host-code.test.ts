import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { hostCodeId } from "../host-code";

let root: string;
const put = (path: string, text: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "host-code-"));
  put("packages/host/src/app/main.ts", "main");
  put("packages/host/src/features/guard.ts", "guard");
  put("packages/host/package.json", "{}");
  put("patches/pi.patch", "patch");
  put("bun.lock", "lock");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it.each([
  ["an edited file", "packages/host/src/features/guard.ts"],
  ["a new file", "packages/host/src/features/new.ts"],
  ["the host's dependencies", "packages/host/package.json"],
  ["the lockfile", "bun.lock"],
  ["a patch", "patches/pi.patch"],
])("changes with %s", async (_, path) => {
  const before = await hostCodeId(root);
  put(path, "changed");
  expect(await hostCodeId(root)).not.toBe(before);
});

it("stays with a change no host loads", async () => {
  const before = await hostCodeId(root);
  put("packages/host/src/features/__tests__/guard.test.ts", "a test");
  put("packages/core/src/app/main.ts", "the server");
  put("packages/web/src/app.tsx", "the web app");
  expect(await hostCodeId(root)).toBe(before);
});

it("names the code this checkout runs", async () => {
  expect(await hostCodeId()).toMatch(/^[0-9a-f]{16}$/);
});
