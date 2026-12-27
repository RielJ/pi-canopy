/**
 * The notes a project keeps in folders of its `.pi`, such as `.pi/plans/a.spec.md`. A node in a
 * worktree of its own may write them without asking: they are where the user and other nodes look for
 * them, and no part of the code that its branch holds.
 *
 * Not notes: a file directly in `.pi` (settings, or commands an extension runs), a folder pi loads
 * code or instructions from, canopy's own folder, and another checkout such as a worktree.
 */
import { lstat } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { inside } from "@/features/protocol/tool-paths";

/** In lower case: the disk of a Mac takes `Extensions` for `extensions`. */
const NOT_NOTES: ReadonlySet<string> = new Set([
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

/** Whether `target` is a note of the project at `checkout`. Both are real paths. */
export async function isProjectNote(checkout: string, target: string): Promise<boolean> {
  const config = join(checkout, ".pi");
  if (!inside(config, target)) return false;
  const [folder, ...rest] = relative(config, target).split(sep);
  if (folder === undefined || rest.length === 0) return false;
  if (NOT_NOTES.has(folder.toLowerCase())) return false;
  for (let at = target; at !== config; at = dirname(at)) {
    if (await exists(join(at, ".git"))) return false;
  }
  return !rest.some((name) => name.toLowerCase() === ".git");
}
