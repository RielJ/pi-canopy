/**
 * The folders canopy keeps inside a git checkout for the files of its nodes. This module owns where
 * they are; the server and the host both use it. Relative imports only (imported as source).
 *
 * - `tmp`: a node's temporary files. `<worktree>/.canopy/tmp`, and in the user's project folder,
 *   which several sessions can share, `<project>/.canopy/tmp/<short thread id>`.
 * - `shared`: files the nodes of a tree hand to each other, `<project>/.canopy/shared/<short tree
 *   id>`. It is in the project folder, so it outlives each node's worktree.
 *
 * `.canopy/<area>/.gitignore` holds `*`, so the area ignores itself and git never lists or commits
 * what is in it. A node can delete it (`rm -rf .canopy`, `git clean -fdx`), so
 * {@link ensureWorkFolder} runs again and again and puts back what is missing.
 *
 * Nothing here follows a link or touches a tracked file: an area that is a file, a link, or has
 * tracked content is not used.
 */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";

const run = promisify(execFile);

/** Everything canopy keeps in a checkout is under this folder. */
export const CANOPY_FOLDER = ".canopy";
const IGNORE_ALL = "*\n";

export type WorkArea = "tmp" | "shared";

/** Where one folder is, without its area. `name` is absent when the checkout has one owner. */
export const WorkFolderPlace = z.object({
  /** The worktree or project folder that holds `.canopy`. */
  checkout: z.string().min(1),
  name: z
    .string()
    .regex(/^[A-Za-z0-9_-]+$/)
    .optional(),
});
export type WorkFolderPlace = z.infer<typeof WorkFolderPlace>;

export type WorkFolder = WorkFolderPlace & { readonly area: WorkArea };

export type EnsuredFolder =
  | { readonly kind: "ready"; readonly path: string }
  /** It does not exist, and the caller did not ask to create it. */
  | { readonly kind: "absent" }
  /** It cannot be used, and nothing was changed that was not canopy's. */
  | { readonly kind: "failed"; readonly message: string };

export function workFolderPath({ checkout, area, name }: WorkFolder): string {
  return join(checkout, CANOPY_FOLDER, area, ...(name === undefined ? [] : [name]));
}

const hasCode = (error: unknown, code: string): boolean =>
  error instanceof Error && "code" in error && error.code === code;

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** What is at `path` itself, not at what a link there points to. */
export async function entryAt(path: string): Promise<"none" | "folder" | "file" | "other"> {
  try {
    const found = await lstat(path);
    if (found.isDirectory()) return "folder";
    return found.isFile() ? "file" : "other";
  } catch (error) {
    if (hasCode(error, "ENOENT") || hasCode(error, "ENOTDIR")) return "none";
    throw error;
  }
}

/** Whether git tracks anything in the area, also when it is deleted on disk. */
export async function isAreaTracked({
  checkout,
  area,
}: Pick<WorkFolder, "checkout" | "area">): Promise<boolean> {
  const env: NodeJS.ProcessEnv = { ...process.env, LC_ALL: "C" };
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete env[name];
  try {
    const { stdout } = await run(
      "git",
      ["-c", "core.fsmonitor=false", "ls-files", "-z", "--", `${CANOPY_FOLDER}/${area}`],
      { cwd: checkout, env, timeout: 30_000 },
    );
    return stdout !== "";
  } catch (error) {
    if (messageOf(error).includes("not a git repository")) return false;
    throw error;
  }
}

async function ignoresAll(file: string): Promise<boolean> {
  return (await entryAt(file)) === "file" && (await readFile(file, "utf8")) === IGNORE_ALL;
}

/**
 * Makes sure the folder is there and ignores itself. `create: false` only repairs an area that
 * exists. Never throws.
 */
export async function ensureWorkFolder(
  folder: WorkFolder,
  { create }: { readonly create: boolean },
): Promise<EnsuredFolder> {
  const { checkout, area } = folder;
  const path = workFolderPath(folder);
  const areaPath = workFolderPath({ checkout, area });
  const ignoreFile = join(areaPath, ".gitignore");
  try {
    const levels = [...new Set([join(checkout, CANOPY_FOLDER), areaPath, path])];
    const missing: string[] = [];
    for (const level of levels) {
      const entry = await entryAt(level);
      if (entry === "none") missing.push(level);
      else if (entry !== "folder") {
        return { kind: "failed", message: `${level} is not a folder canopy can use.` };
      }
    }
    const isIgnored = await ignoresAll(ignoreFile);
    if (missing.length === 0 && isIgnored) return { kind: "ready", path };
    if (!create && missing.includes(areaPath)) return { kind: "absent" };
    if (!isIgnored && (await isAreaTracked(folder))) {
      return { kind: "failed", message: `${areaPath} has files that git tracks.` };
    }
    if (create) {
      for (const level of missing) {
        await mkdir(level).catch(async (error: unknown) => {
          // Another session of the same project made it.
          if (!hasCode(error, "EEXIST") || (await entryAt(level)) !== "folder") throw error;
        });
      }
    }
    if (!isIgnored) {
      // A rename replaces a link instead of writing through it.
      const draft = `${ignoreFile}.${randomUUID()}`;
      try {
        await writeFile(draft, IGNORE_ALL, { flag: "wx" });
        await rename(draft, ignoreFile);
      } catch (error) {
        await rm(draft, { force: true });
        throw error;
      }
    }
    return create || !missing.includes(path) ? { kind: "ready", path } : { kind: "absent" };
  } catch (error) {
    return { kind: "failed", message: messageOf(error) };
  }
}
