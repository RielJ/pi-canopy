/**
 * What a node that writes may change in the project folder without asking, when it works in a
 * worktree of its own: the project's code and its notes, such as `.pi/plans/a.spec.md` (the user's
 * choice, 2026-12-28).
 *
 * Not: git's own folder, another checkout such as a worktree, and in `.pi` a file directly in it
 * (settings, or commands an extension runs), a folder pi loads code or instructions from, and
 * canopy's own folder.
 */
import { lstat } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { inside } from "@/features/protocol/tool-paths";

/** Folders of `.pi`, in lower case: the disk of a Mac takes `Extensions` for `extensions`. */
const PI_LOADS: ReadonlySet<string> = new Set([
  "agent",
  "agents",
  "canopy",
  "extensions",
  "git",
  "npm",
  "prompts",
  "skills",
  "themes",
]);

const exists = (path: string): Promise<boolean> =>
  lstat(path).then(
    () => true,
    () => false,
  );

/** Whether `target` in the project at `checkout` is open to writes. Both are real paths. */
export async function isProjectWrite(checkout: string, target: string): Promise<boolean> {
  if (target === checkout || !inside(checkout, target)) return false;
  const names = relative(checkout, target)
    .split(sep)
    .map((name) => name.toLowerCase());
  if (names.includes(".git")) return false;
  // `.pi` itself, a file in it, or a folder pi loads. Also in a package of a monorepo.
  const config = names.indexOf(".pi");
  if (config !== -1) {
    const [folder, ...rest] = names.slice(config + 1);
    if (folder === undefined || rest.length === 0 || PI_LOADS.has(folder)) return false;
  }
  for (let at = target; at !== checkout; at = dirname(at)) {
    if (await exists(join(at, ".git"))) return false;
  }
  return true;
}
