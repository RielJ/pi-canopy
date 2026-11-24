/**
 * The folder browser (FR-P10): list child directories under the browse roots, and `git init` a
 * folder there. Every path is resolved with `realpath` before the browse-roots check, so a symlink
 * cannot reach outside a root. git runs through `execFile` with an argv array and no shell.
 */
import { execFile } from "node:child_process";
import { mkdir, readdir, realpath, stat } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import type { BrowseFsResponse } from "@pi-canopy/shared/api/endpoints";
import type { FsEntry } from "@pi-canopy/shared/projects/fs-entry";

const execFileAsync = promisify(execFile);

export type FsResult<T> =
  | { readonly kind: "ok"; readonly value: T }
  /** Outside every browse root, or not a directory. */
  | { readonly kind: "invalid"; readonly message: string };

/** Whether `path` is `root` or inside it. Both must be resolved already. */
export function isInside(path: string, root: string): boolean {
  return path === root || path.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);
}

async function realOrUndefined(path: string): Promise<string | undefined> {
  try {
    return await realpath(path);
  } catch {
    return undefined;
  }
}

async function isGitRepo(path: string): Promise<boolean> {
  try {
    await stat(join(path, ".git"));
    return true;
  } catch {
    return false;
  }
}

async function entryFor(path: string): Promise<FsEntry> {
  return { name: basename(path) || path, path, isGit: await isGitRepo(path) };
}

/** The browse roots that exist, resolved. */
async function resolvedRoots(roots: readonly string[]): Promise<string[]> {
  const real = await Promise.all(roots.map((root) => realOrUndefined(resolve(root))));
  return [...new Set(real.filter((root): root is string => root !== undefined))];
}

export async function browseFs({
  roots,
  path,
}: {
  roots: readonly string[];
  path?: string | undefined;
}): Promise<FsResult<BrowseFsResponse>> {
  const real = await resolvedRoots(roots);
  if (path === undefined) {
    const entries = await Promise.all(real.map(entryFor));
    return { kind: "ok", value: { path: null, parent: null, entries } };
  }
  const target = await realOrUndefined(resolve(path));
  const root = target === undefined ? undefined : real.find((r) => isInside(target, r));
  if (target === undefined || root === undefined) {
    return { kind: "invalid", message: `${path} is outside the browse roots` };
  }
  let names: string[];
  try {
    const dirents = await readdir(target, { withFileTypes: true });
    names = [];
    for (const dirent of dirents) {
      if (dirent.name.startsWith(".")) continue;
      const child = join(target, dirent.name);
      if (dirent.isDirectory()) names.push(dirent.name);
      else if (dirent.isSymbolicLink()) {
        // A link is listed only when it resolves to a directory under a browse root.
        const linked = await realOrUndefined(child);
        if (linked === undefined || !real.some((r) => isInside(linked, r))) continue;
        if ((await stat(linked)).isDirectory()) names.push(dirent.name);
      }
    }
  } catch {
    return { kind: "invalid", message: `${path} is not a readable directory` };
  }
  names.sort((a, b) => a.localeCompare(b));
  const entries = await Promise.all(names.map((name) => entryFor(join(target, name))));
  const parent = target === root ? null : dirname(target);
  return { kind: "ok", value: { path: target, parent, entries } };
}

/**
 * Create `path` (and missing parents) under a browse root and run `git init -b main` in it. The
 * nearest existing ancestor is resolved first, so a symlinked ancestor cannot escape the roots.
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
  const wanted = resolve(path);
  let existing = wanted;
  let rest = "";
  let resolvedAncestor = await realOrUndefined(existing);
  while (resolvedAncestor === undefined && dirname(existing) !== existing) {
    rest = rest === "" ? basename(existing) : join(basename(existing), rest);
    existing = dirname(existing);
    resolvedAncestor = await realOrUndefined(existing);
  }
  if (resolvedAncestor === undefined) {
    return { kind: "invalid", message: `${path} is outside the browse roots` };
  }
  const target = rest === "" ? resolvedAncestor : join(resolvedAncestor, rest);
  if (!real.some((root) => isInside(target, root) && target !== root)) {
    return { kind: "invalid", message: `${path} is outside the browse roots` };
  }
  try {
    await mkdir(target, { recursive: true });
    await execFileAsync("git", ["init", "--quiet", "-b", "main"], {
      cwd: target,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      timeout: 10_000,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { kind: "invalid", message: `git init failed: ${message}` };
  }
  return { kind: "ok", value: await entryFor(target) };
}
