import { describe, expect, it } from "vitest";
import { foregroundCommand, parseProcesses, readableCommand } from "../processes";

describe("foregroundCommand", () => {
  const processes = parseProcesses(
    [
      "  100     1   100 -zsh",
      "  200     1   230 -zsh",
      "  230   200   230 node /opt/homebrew/bin/pnpm.cjs dev",
      "  300     1   999 -zsh",
      "",
    ].join("\n"),
  );

  it("is undefined at the prompt, and for a shell that is gone", () => {
    expect(foregroundCommand(processes, 100)).toBeUndefined();
    expect(foregroundCommand(processes, 12)).toBeUndefined();
  });

  it("names the command that has the terminal", () => {
    expect(foregroundCommand(processes, 200)).toBe("pnpm dev");
  });

  it("still counts as running when a pipeline's first process has ended", () => {
    expect(foregroundCommand(processes, 300)).toBe("command");
  });
});

it.each([
  ["/usr/bin/vim notes.md", "vim notes.md"],
  ["node server.js", "node server.js"],
  ["python3 /opt/homebrew/bin/mitmproxy -p 80", "mitmproxy -p 80"],
])("readableCommand(%j) is %j", (command, expected) => {
  expect(readableCommand(command)).toBe(expected);
});
