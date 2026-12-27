/**
 * The paths a tool call names, as the guard (`canopy-node/node-guard.ts`) reads them, and what the
 * user can allow so that one may be read.
 *
 * The server imports this file as source, so it uses relative imports only.
 */
import { realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;

/** The absolute path a tool would touch, before symlinks. */
export function toolTargetPath(cwd: string, raw: string): string {
  let path = raw.replace(UNICODE_SPACES, " ");
  if (path.startsWith("@")) path = path.slice(1);
  if (path === "~") path = homedir();
  else if (path.startsWith("~/")) path = join(homedir(), path.slice(2));
  else if (path.startsWith("file://")) {
    try {
      path = fileURLToPath(path);
    } catch {
      // As pi does: a malformed URL stays an ordinary path.
    }
  }
  return resolve(cwd, path);
}

/** `path` with symlinks resolved through its deepest existing ancestor. */
export async function realTarget(path: string): Promise<string> {
  const rest: string[] = [];
  let current = path;
  for (;;) {
    try {
      return join(await realpath(current), ...rest);
    } catch {
      const parent = dirname(current);
      if (parent === current) return path;
      rest.unshift(basename(current));
      current = parent;
    }
  }
}

export async function realFolder(path: string): Promise<string> {
  return realTarget(resolve(path));
}

export function inside(folder: string, path: string): boolean {
  const rel = relative(folder, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** Why the guard asks about a read of `target`, a real path. The server compares it. */
export function outsideReadReason(target: string): string {
  return `reads ${target}, outside the node's worktree`;
}

/**
 * What to allow so that `target` can be read: its folder. Never the home folder or one above it: a
 * file there is allowed alone, and the folder itself not at all (undefined).
 */
export async function readFolder(target: string): Promise<string | undefined> {
  const isFolder = await stat(target).then(
    (found) => found.isDirectory(),
    () => false,
  );
  const folder = isFolder ? target : dirname(target);
  if (!inside(folder, await realFolder(homedir()))) return folder;
  return isFolder ? undefined : target;
}
