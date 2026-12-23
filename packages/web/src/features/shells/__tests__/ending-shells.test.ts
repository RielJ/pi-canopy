import { describe, expect, it } from "vitest";
import { endingShellsText } from "../ending-shells";

const running = (command: string) => ({ state: { kind: "running" as const, command } });
const IDLE = { state: { kind: "idle" as const } };

describe("endingShellsText", () => {
  it.each([
    [[IDLE], "1 open shell closes."],
    [[running("pnpm dev")], "1 open shell closes, which stops pnpm dev."],
    [[running("pnpm dev"), IDLE], "2 open shells close, which stops pnpm dev."],
    [[running("pnpm dev"), running("vim")], "2 open shells close, which stops pnpm dev and vim."],
  ])("%j", (shells, text) => {
    expect(endingShellsText(shells)).toBe(text);
  });
});
