/**
 * Cleans up the folders canopy keeps in a checkout (`@pi-canopy/shared/work-folders/work-folders`). Nothing
 * here follows a link, and an area with files that git tracks is not canopy's and stays as it is.
 */
import { chmod, lstat, readdir, readFile, rm, rmdir } from "node:fs/promises";
import { join } from "node:path";
import {
  canopyLevels,
  type WorkFolder,
  workFolderPath,
} from "@pi-canopy/shared/work-folders/work-folders";
import { ensureWorkFolder, entryAt, ownArea } from "./work-folder-disk";

const OWNER_ALL = 0o700;

/** Git ignores canopy's folders in a checkout again when a node deleted the `.gitignore` there. */
export async function repairWorkFolders(checkout: string): Promise<void> {
  // One that cannot be repaired is not canopy's: git lists its files like any other.
  for (const area of ["tmp", "shared"] as const) {
    await ensureWorkFolder({ checkout, area }, { create: false });
  }
}

/** Lets the owner delete what is in `folder`: a read-only folder keeps its files. */
export async function makeDeletable(folder: string): Promise<void> {
  const { mode } = await lstat(folder);
  if ((mode & OWNER_ALL) !== OWNER_ALL) await chmod(folder, (mode & 0o777) | OWNER_ALL);
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    if (entry.isDirectory()) await makeDeletable(join(folder, entry.name));
  }
}

/** Removes the area, `.pi/canopy` and `.pi`, each only when nothing else is in it. */
async function removeEmpty({ checkout, area }: Pick<WorkFolder, "checkout" | "area">) {
  const areaPath = workFolderPath({ checkout, area });
  const left = await readdir(areaPath);
  const ignoreFile = join(areaPath, ".gitignore");
  if (left.some((name) => name !== ".gitignore")) return;
  if (left.length > 0) {
    if ((await entryAt(ignoreFile)) !== "file") return;
    if ((await readFile(ignoreFile, "utf8")).trim() !== "*") return;
    await rm(ignoreFile);
  }
  try {
    await rmdir(areaPath);
    for (const level of canopyLevels(checkout).toReversed()) await rmdir(level);
  } catch {
    // Something is in it, perhaps a folder another session just made: that one needs the ignore file.
    await ensureWorkFolder({ checkout, area }, { create: false });
  }
}

/** Deletes one folder of a checkout. False: there was none of canopy's. */
export async function removeWorkFolder(folder: WorkFolder): Promise<boolean> {
  const path = workFolderPath(folder);
  if ((await entryAt(path)) !== "folder" || (await ownArea(folder)) === undefined) return false;
  await makeDeletable(path);
  await rm(path, { recursive: true, force: true });
  await removeEmpty(folder);
  return true;
}
