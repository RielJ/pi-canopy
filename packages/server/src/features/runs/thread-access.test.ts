import { describe, expect, it } from "vitest";
import { allowlistAccess } from "./thread-access";

describe("allowlistAccess", () => {
  it("shows each repo script once, under its first argv", () => {
    const access = allowlistAccess({
      repo: [
        { name: "test", argv: ["pnpm", "test"], extraArgs: "append" },
        { name: "test", argv: ["pnpm", "run", "test"], extraArgs: "append" },
        { name: "lint", argv: ["pnpm", "lint"], extraArgs: "none" },
      ],
      saved: [],
    });
    expect(access.repo).toEqual([
      { name: "test", argv: ["pnpm", "test"], extraArgs: "append" },
      { name: "lint", argv: ["pnpm", "lint"], extraArgs: "none" },
    ]);
  });

  it("keeps saved commands and drops an empty argv", () => {
    const access = allowlistAccess({ repo: [], saved: [["just", "check"], []] });
    expect(access.saved).toEqual([["just", "check"]]);
  });
});
