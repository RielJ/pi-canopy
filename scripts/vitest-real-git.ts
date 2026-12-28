/**
 * On macOS `/usr/bin/git` is a launcher that looks the real git up on every call: 8.5 ms of CPU per
 * call instead of 2.9 ms. The core tests make about 21,000 git calls, so that was much of the
 * suite's CPU. The vitest configs import this before any worker copies `process.env`: it puts the
 * folder of the git the launcher would run first on PATH.
 *
 * No `Bun` API: a run without `--bun` loads this on Node.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

const LAUNCHER_FOLDER = "/usr/bin";

/** `searchPath` with the real git's folder first, when the git it finds is the macOS launcher. */
export function withRealGit({
  searchPath,
  hasGit,
  findRealGit,
}: {
  searchPath: string;
  hasGit: (folder: string) => boolean;
  /** Asks macOS for the git behind the launcher. Throws without the developer tools. */
  findRealGit: () => string;
}): string {
  if (searchPath.split(path.delimiter).find(hasGit) !== LAUNCHER_FOLDER) return searchPath;
  try {
    return [path.dirname(findRealGit()), searchPath].join(path.delimiter);
  } catch {
    return searchPath;
  }
}

if (process.platform === "darwin") {
  process.env.PATH = withRealGit({
    searchPath: process.env.PATH ?? "",
    hasGit: (folder) => existsSync(path.join(folder, "git")),
    findRealGit: () =>
      execFileSync("/usr/bin/xcrun", ["-f", "git"], { encoding: "utf8", stdio: "pipe" }).trim(),
  });
}
