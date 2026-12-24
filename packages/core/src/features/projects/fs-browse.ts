/**
 * The folder browser: list child folders under the browse roots, and `git init` a folder there.
 * Every path is resolved with `realpath` before the browse-roots check, so a symlink cannot reach
 * outside a root.
 */
import { mkdir, readdir, realpath, stat } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import type { FsEntry } from "@pi-canopy/shared/projects/project";
import type { BrowseFsResponse } from "@pi-canopy/shared/projects/project-requests";
import { describeFailure, runGit } from "@/lib/git/run-git";
import { isGitRepo } from "./project-repo";

export type FsResult<T> =
  | { readonly kind: "ok"; readonly value: T }
  /** Outside every browse root, or not a folder. */
  | { readonly kind: "invalid"; readonly message: string };

const outside = (path: string): { kind: "invalid"; message: string } => ({
  kind: "invalid",
  message: `${path} is outside the browse roots`,
});

/** Whether `path` is `root` or inside it. Both must be resolved already. */
export function isInside(path: string, root: string): boolean {
  return path === root || path.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);
}

export const realOrUndefined = (path: string): Promise<string | undefined> =>
  realpath(path).catch(() => undefined);

const isFolder = (path: string): Promise<boolean> =>
  stat(path).then(
    (stats) => stats.isDirectory(),
    () => false,
  );

async function entryFor(path: string, name = basename(path) || path): Promise<FsEntry> {
  return { name, path, isGit: await isGitRepo(path) };
}

/** The browse roots that exist, resolved. */
export async function resolvedRoots(roots: readonly string[]): Promise<string[]> {
  const real = await Promise.all(roots.map((root) => realOrUndefined(resolve(root))));
  return [...new Set(real.filter((root) => root !== undefined))];
}

export async function browseFs({
  roots,
  path,
}: {
  roots: readonly string[];
  path?: string | undefined;
}): Promise<FsResult<BrowseFsResponse>> {
  const real = await resolvedRoots(roots);
  const allowed = (target: string): boolean => real.some((root) => isInside(target, root));
  if (path === undefined) {
    const entries = await Promise.all(real.map((root) => entryFor(root)));
    return { kind: "ok", value: { path: null, parent: null, entries } };
  }
  const target = await realOrUndefined(resolve(path));
  if (target === undefined || !allowed(target)) return outside(path);

  const dirents = await readdir(target, { withFileTypes: true }).catch(() => undefined);
  if (dirents === undefined) {
    return { kind: "invalid", message: `${path} is not a readable folder` };
  }
  const listed = await Promise.all(
    dirents.map(async (dirent) => {
      if (dirent.name.startsWith(".")) return undefined;
      const child = join(target, dirent.name);
      if (dirent.isDirectory()) return entryFor(child);
      if (!dirent.isSymbolicLink()) return undefined;
      // A link is listed only when it resolves to a folder under a browse root.
      const linked = await realOrUndefined(child);
      if (linked === undefined || !allowed(linked) || !(await isFolder(linked))) return undefined;
      return entryFor(linked, dirent.name);
    }),
  );
  const entries = listed
    .filter((entry) => entry !== undefined)
    .sort((a, b) => a.name.localeCompare(b.name));
  const above = dirname(target);
  const parent = above !== target && allowed(above) ? above : null;
  return { kind: "ok", value: { path: target, parent, entries } };
}

/**
 * Creates `path` (and missing parents) under a browse root and runs `git init -b main` in it. The
 * nearest existing ancestor is resolved first, so a symlinked ancestor cannot leave the roots.
 * Running it twice is harmless: `git init` on a repo only reinitialises.
 */
export async function gitInit({
  roots,
  path,
}: {
  roots: readonly string[];
  path: string;
}): Promise<FsResult<FsEntry>> {
  const real = await resolvedRoots(roots);
  const missing: string[] = [];
  let existing = resolve(path);
  let ancestor = await realOrUndefined(existing);
  while (ancestor === undefined && dirname(existing) !== existing) {
    missing.unshift(basename(existing));
    existing = dirname(existing);
    ancestor = await realOrUndefined(existing);
  }
  if (ancestor === undefined) return outside(path);
  const target = join(ancestor, ...missing);
  if (!real.some((root) => isInside(target, root) && target !== root)) return outside(path);
  try {
    await mkdir(target, { recursive: true });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { kind: "invalid", message: `could not create ${path}: ${reason}` };
  }
  const args = ["init", "--quiet", "-b", "main"];
  const result = await runGit({ cwd: target, args });
  if (result.kind !== "ok") return { kind: "invalid", message: describeFailure(args, result) };
  return { kind: "ok", value: await entryFor(target) };
}
