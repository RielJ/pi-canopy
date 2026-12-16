import { describe, expect, it } from "vitest";
import { AcceptListSchema, acceptCommandProblem } from "../accept";

describe("acceptCommandProblem", () => {
  it.each([
    "pnpm test",
    "pnpm test -- packages/web/src/features/chat",
    "pnpm exec vitest run src/a.test.ts",
    "node --test=src/x.test.js",
  ])("accepts %j", (command) => {
    expect(acceptCommandProblem(command)).toBeNull();
  });

  it.each([
    ["pnpm lint; pnpm test", "`;`"],
    ["pnpm lint && pnpm test", "`&`"],
    ["pnpm test | tee out", "`|`"],
    ["echo $(id)", "`$(`"],
    ["echo `id`", "backticks"],
    ["pnpm test > out", "redirection"],
    ["cd packages/web", "cd"],
    ["cat /etc/passwd", "absolute path /etc/passwd"],
    ["node ~/x.js", "absolute path ~/x.js"],
    ["node --config=/tmp/c.json", "absolute path /tmp/c.json"],
  ])("refuses %j", (command, why) => {
    expect(acceptCommandProblem(command)).toContain(why);
  });
});

describe("AcceptListSchema", () => {
  it("holds 1 to 5 commands", () => {
    expect(AcceptListSchema.safeParse([]).success).toBe(false);
    expect(AcceptListSchema.safeParse(Array(5).fill("pnpm test")).success).toBe(true);
    expect(AcceptListSchema.safeParse(Array(6).fill("pnpm test")).success).toBe(false);
  });
});
