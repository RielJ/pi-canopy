import { describe, expect, it } from "vitest";
import { findHeavyCommand } from "./heavy-command";

describe("findHeavyCommand", () => {
  it.each([
    ["vitest run src/a.test.ts", "vitest"],
    ["pnpm test", "pnpm test"],
    ["pnpm --filter @pi-canopy/server test", "pnpm test"],
    ["pnpm -s exec vitest run", "vitest"],
    ["pnpm vitest", "vitest"],
    ["npx playwright test", "playwright"],
    ["./node_modules/.bin/vitest", "vitest"],
    ["CI=1 vitest", "vitest"],
    ["env CI=1 vitest", "vitest"],
    ["pnpm run build && tsc -b", "tsc -b"],
    ["cd packages/web\nnpm test", "npm test"],
  ])("refuses %j", (command, found) => {
    expect(findHeavyCommand(command)).toBe(found);
  });

  it.each([
    "rg vitest src",
    "cat vitest.config.ts",
    "pnpm run typecheck",
    "tsc -p tsconfig.json",
    "git log --grep test",
    "echo 'pnpm test'",
  ])("allows %j", (command) => {
    expect(findHeavyCommand(command)).toBeUndefined();
  });

  it("uses the patterns it is given", () => {
    expect(findHeavyCommand("just ci", [["just", "ci"]])).toBe("just ci");
    expect(findHeavyCommand("vitest", [["just", "ci"]])).toBeUndefined();
  });
});
