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
    ["pnpm test:e2e:full", "pnpm test:*"],
    ["pnpm --filter frontend run test:unit", "pnpm test:*"],
    ["npm run test:e2e", "npm test:*"],
    ["yarn test:api", "yarn test:*"],
    ["bun run test:e2e", "bun test:*"],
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
    "pnpm run testing",
    "pnpm run typecheck:test",
  ])("allows %j", (command) => {
    expect(findHeavyCommand(command)).toBeUndefined();
  });

  it("uses the patterns it is given", () => {
    expect(findHeavyCommand("just ci", [["just", "ci"]])).toBe("just ci");
    expect(findHeavyCommand("vitest", [["just", "ci"]])).toBeUndefined();
  });

  it("treats a trailing * in a pattern word as a prefix", () => {
    expect(findHeavyCommand("just e2e-full", [["just", "e2e*"]])).toBe("just e2e*");
    expect(findHeavyCommand("just lint", [["just", "e2e*"]])).toBeUndefined();
  });
});
