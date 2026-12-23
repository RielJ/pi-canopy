import { describe, expect, it } from "vitest";
import { isAtFreePrompt, parseProcesses } from "../processes";
import { hasTextAfter, screenWithNote } from "../sleep";

describe("hasTextAfter", () => {
  it("is true from the first letter until Enter, Ctrl-C or Ctrl-U", () => {
    expect(hasTextAfter("g", false)).toBe(true);
    expect(hasTextAfter("\x1b[A", false)).toBe(true);
    for (const keys of ["git status\r", "\x03", "\x15"])
      expect(hasTextAfter(keys, true)).toBe(false);
  });

  it("ignores what the terminal sends by itself", () => {
    for (const report of ["\x1b[I", "\x1b[O", "\x1b[?1;2c", "\x1b[>0;276;0c", "\x1b[12;1R"]) {
      expect(hasTextAfter(report, false)).toBe(false);
      expect(hasTextAfter(report, true)).toBe(true);
    }
    expect(hasTextAfter("\x1b]11;rgb:0a/0b/0c\x1b\\", false)).toBe(false);
  });
});

describe("isAtFreePrompt", () => {
  it("needs a shell that has the terminal and no children", () => {
    const processes = parseProcesses(
      [
        "10 1 10 -zsh",
        "20 1 21 -zsh",
        "21 20 21 vim",
        "30 1 30 /bin/zsh -l",
        "31 30 30 sleep 50",
        "40 1 40 vim notes.md",
      ].join("\n"),
    );
    const free = [10, 20, 30, 40, 99].filter((pid) => isAtFreePrompt(processes, pid));
    expect(free).toEqual([10]);
  });
});

describe("screenWithNote", () => {
  it("says how long ago it slept", () => {
    const at = (ms: number) =>
      screenWithNote({
        saved: { folder: "/repo", screen: "old", sleptAt: 0 },
        program: "zsh",
        next: "New shell in the same folder.",
        now: ms,
      });
    expect(at(2 * 3_600_000)).toContain("── zsh slept 2h ago. New shell in the same folder. ──");
    expect(at(5 * 60_000)).toContain("5m ago");
    expect(at(49 * 3_600_000)).toContain("2d ago");
  });
});
