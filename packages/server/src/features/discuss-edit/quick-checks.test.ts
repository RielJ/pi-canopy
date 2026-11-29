import { describe, expect, it } from "vitest";
import { quickChecksFrom } from "./quick-checks";

const scripts = (body: Record<string, string>) => JSON.stringify({ scripts: body });

describe("quickChecksFrom (tree-roles FR-DE7, O1)", () => {
  it("runs typecheck then lint with the repository's package manager", () => {
    expect(
      quickChecksFrom({
        packageJson: scripts({ lint: "oxlint", typecheck: "tsc", test: "vitest" }),
        lockfiles: ["pnpm-lock.yaml"],
      }),
    ).toEqual([
      ["pnpm", "typecheck"],
      ["pnpm", "lint"],
    ]);
  });

  it("skips a script the repository does not define", () => {
    expect(quickChecksFrom({ packageJson: scripts({ lint: "eslint ." }), lockfiles: [] })).toEqual([
      ["npm", "run", "lint"],
    ]);
  });

  it("is empty without a package.json", () => {
    expect(quickChecksFrom({ packageJson: undefined, lockfiles: [] })).toEqual([]);
  });
});
