/**
 * The folders canopy keeps inside a git checkout for the files of its nodes. This module owns where
 * they are and every rule about them; the server and the host both use it, each with its own
 * {@link WorkFolderDisk}.
 *
 * - `tmp`: a node's temporary files. `<worktree>/.pi/canopy/tmp`, and in the user's project folder,
 *   which several sessions can share, `<project>/.pi/canopy/tmp/<short thread id>`.
 * - `shared`: files the nodes of a tree hand to each other, `<project>/.pi/canopy/shared/<short
 *   tree id>`. It is in the project folder, so it outlives each node's worktree.
 *
 * `.pi/canopy/<area>/.gitignore` holds `*`, so the area ignores itself and git never lists or
 * commits what is in it. A node can delete it (`rm -rf .pi/canopy`, `git clean -fdx`), so
 * {@link ensureWorkFolder} runs again and again and puts back what is missing.
 *
 * `.pi` can hold the project's own files, so only `.pi/canopy` is canopy's.
 *
 * Nothing here follows a link or touches a tracked file: an area that is a file, a link, or has
 * tracked content is not used.
 */
import { z } from "zod";

/** Everything canopy keeps in a checkout is under this folder. */
export const CANOPY_FOLDER = ".pi/canopy";
const IGNORE_ALL = "*\n";

export type WorkArea = "tmp" | "shared";

/** Where one folder is, without its area. `name` is absent when the checkout has one owner. */
export const WorkFolderPlace = z.object({
  /** The worktree or project folder that holds `.pi/canopy`. */
  checkout: z.string().min(1),
  name: z
    .string()
    .regex(/^[A-Za-z0-9_-]+$/)
    .optional(),
});
export type WorkFolderPlace = z.infer<typeof WorkFolderPlace>;

export type WorkFolder = WorkFolderPlace & { readonly area: WorkArea };
type Area = Pick<WorkFolder, "checkout" | "area">;

export type EnsuredFolder =
  | { readonly kind: "ready"; readonly path: string }
  /** It does not exist, and the caller did not ask to create it. */
  | { readonly kind: "absent" }
  /** It cannot be used, and nothing was changed that was not canopy's. */
  | { readonly kind: "failed"; readonly message: string };

/** The disk and git operations the rules need. An operation that fails rejects. */
export interface WorkFolderDisk {
  /** What is at `path` itself, not at what a link there points to. */
  entryAt(path: string): Promise<"none" | "folder" | "file" | "other">;
  readText(path: string): Promise<string>;
  /** Makes one folder in a folder that exists. `exists`: something is at `path` already. */
  makeFolder(path: string): Promise<"made" | "exists">;
  /** Writes the whole file in one step. A link at `path` is replaced, never written through. */
  replaceFile(path: string, text: string): Promise<void>;
  /** Runs `git ls-files -z -- <path>` in `checkout`, with git's messages in English. */
  listTracked(
    checkout: string,
    path: string,
  ): Promise<
    | { readonly kind: "ok"; readonly stdout: string }
    | { readonly kind: "failed"; readonly message: string }
  >;
}

export function workFolderPath({ checkout, area, name }: WorkFolder): string {
  const areaPath = `${checkout.replace(/\/+$/, "")}/${CANOPY_FOLDER}/${area}`;
  return name === undefined ? areaPath : `${areaPath}/${name}`;
}

/** `.pi` and `.pi/canopy`, outermost first: either one can be a link. */
export function canopyLevels(checkout: string): readonly string[] {
  const base = checkout.replace(/\/+$/, "");
  const names = CANOPY_FOLDER.split("/");
  return names.map((_, index) => [base, ...names.slice(0, index + 1)].join("/"));
}

/** Whether git tracks anything in the area, also when it is deleted on disk. */
async function isAreaTracked(disk: WorkFolderDisk, { checkout, area }: Area): Promise<boolean> {
  const listed = await disk.listTracked(checkout, `${CANOPY_FOLDER}/${area}`);
  if (listed.kind === "ok") return listed.stdout !== "";
  if (listed.message.includes("not a git repository")) return false;
  throw new Error(listed.message);
}

/** The path of an area that is there and canopy's own. */
export async function ownArea(
  disk: WorkFolderDisk,
  { checkout, area }: Area,
): Promise<string | undefined> {
  // Not the argument as it came: with a `name` in it, a linked area would go unnoticed.
  const path = workFolderPath({ checkout, area });
  for (const level of [...canopyLevels(checkout), path]) {
    if ((await disk.entryAt(level)) !== "folder") return undefined;
  }
  return (await isAreaTracked(disk, { checkout, area })) ? undefined : path;
}

async function ignoresAll(disk: WorkFolderDisk, file: string): Promise<boolean> {
  return (await disk.entryAt(file)) === "file" && (await disk.readText(file)) === IGNORE_ALL;
}

/**
 * Makes sure the folder is there and ignores itself. `create: false` only repairs an area that
 * exists. Never throws.
 */
export async function ensureWorkFolder(
  disk: WorkFolderDisk,
  folder: WorkFolder,
  { create }: { readonly create: boolean },
): Promise<EnsuredFolder> {
  const { checkout, area } = folder;
  const path = workFolderPath(folder);
  const areaPath = workFolderPath({ checkout, area });
  const ignoreFile = `${areaPath}/.gitignore`;
  try {
    const missing: string[] = [];
    for (const level of new Set([...canopyLevels(checkout), areaPath, path])) {
      const entry = await disk.entryAt(level);
      if (entry === "none") missing.push(level);
      else if (entry !== "folder") {
        return { kind: "failed", message: `${level} is not a folder canopy can use.` };
      }
    }
    const isIgnored = await ignoresAll(disk, ignoreFile);
    if (missing.length === 0 && isIgnored) return { kind: "ready", path };
    if (!create && missing.includes(areaPath)) return { kind: "absent" };
    if (!isIgnored && (await isAreaTracked(disk, folder))) {
      return { kind: "failed", message: `${areaPath} has files that git tracks.` };
    }
    if (create) {
      for (const level of missing) {
        // `exists`: another session of the same project made it.
        if ((await disk.makeFolder(level)) === "made") continue;
        if ((await disk.entryAt(level)) !== "folder") {
          return { kind: "failed", message: `${level} is not a folder canopy can use.` };
        }
      }
    }
    if (!isIgnored) await disk.replaceFile(ignoreFile, IGNORE_ALL);
    return create || !missing.includes(path) ? { kind: "ready", path } : { kind: "absent" };
  } catch (error) {
    return { kind: "failed", message: error instanceof Error ? error.message : String(error) };
  }
}
