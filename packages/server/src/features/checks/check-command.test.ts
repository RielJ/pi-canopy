import { describe, expect, it } from "vitest";
import { parseCheckCommand } from "./check-command";

describe("parseCheckCommand", () => {
  it("splits a single command into an argv", () => {
    expect(parseCheckCommand("pnpm test -- 'a b.test.ts'")).toEqual({
      ok: true,
      argv: ["pnpm", "test", "--", "a b.test.ts"],
    });
  });

  it("keeps a $NAME literal instead of expanding it", () => {
    expect(parseCheckCommand("echo $HOME")).toEqual({ ok: true, argv: ["echo", "$HOME"] });
  });

  it.each([
    ["pnpm lint && pnpm test", "one command"],
    ["pnpm test | tee out", "one command"],
    ["pnpm test; rm -rf x", "one command"],
    ["echo $(whoami)", "substitution"],
    ["echo `whoami`", "substitution"],
    ["cd packages/web", "cd"],
    ["", "empty"],
  ])("refuses %j", (command, reason) => {
    expect(parseCheckCommand(command)).toEqual({
      ok: false,
      reason: expect.stringMatching(new RegExp(reason, "i")),
    });
  });
});
