import { describe, expect, it } from "vitest";
import { withRealGit } from "./vitest-real-git";

const TOOLS = "/Library/Developer/CommandLineTools/usr/bin";
const inFolders =
  (...folders: string[]) =>
  (folder: string) =>
    folders.includes(folder);

describe("withRealGit", () => {
  it("puts the real git before the macOS launcher", () => {
    const searchPath = "/opt/bun:/usr/bin:/bin";
    expect(
      withRealGit({
        searchPath,
        hasGit: inFolders("/usr/bin"),
        findRealGit: () => `${TOOLS}/git`,
      }),
    ).toBe(`${TOOLS}:${searchPath}`);
  });

  it("keeps a git the person installed themselves", () => {
    const searchPath = "/opt/homebrew/bin:/usr/bin";
    expect(
      withRealGit({
        searchPath,
        hasGit: inFolders("/opt/homebrew/bin", "/usr/bin"),
        findRealGit: () => `${TOOLS}/git`,
      }),
    ).toBe(searchPath);
  });

  it("changes nothing when macOS cannot name the real git", () => {
    expect(
      withRealGit({
        searchPath: "/usr/bin",
        hasGit: inFolders("/usr/bin"),
        findRealGit: () => {
          throw new Error("no developer tools");
        },
      }),
    ).toBe("/usr/bin");
  });
});
