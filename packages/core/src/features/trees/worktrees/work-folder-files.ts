/**
 * Cleans up the folders canopy keeps in a checkout (`@pi-canopy/host/protocol/work-folders`). Nothing
 * here follows a link, and an area with files that git tracks is not canopy's and stays as it is.
 */
import { chmod, lstat, readdir, readFile, rm, rmdir } from "node:fs/promises";
import { join } from "node:path";
import {
  CANOPY_FOLDER,
  ensureWorkFolder,
  entryAt,
  isAreaTracked,
  type WorkFolder,
  workFolderPath,
} from "@pi-canopy/host/protocol/work-folders";

const OWNER_ALL = 0o700;

/** Git ignores canopy's folders in a checkout again when a node deleted the `.gitignore` there. */
export async function repairWorkFolders(checkout: string): Promise<void> {
  // One that cannot be repaired is not canopy's: git lists its files like any other.
  for (const area of ["tmp", "shared"] as const) {
    await ensureWorkFolder({ checkout, area }, { create: false });
  }
}

/** The path of an area that is there and canopy's own. */
export async function ownArea({
  checkout,
  area,
}: Pick<WorkFolder, "checkout" | "area">): Promise<string | undefined> {
  // Not the argument as it came: with a `name` in it, a linked area would go unnoticed.
  const path = workFolderPath({ checkout, area });
  for (const level of [join(checkout, CANOPY_FOLDER), path]) {
    if ((await entryAt(level)) !== "folder") return undefined;
  }
  return (await isAreaTracked({ checkout, area })) ? undefined : path;
}

/** Lets the owner delete what is in `folder`: a read-only folder keeps its files. */
export async function makeDeletable(folder: string): Promise<void> {
  const { mode } = await lstat(folder);
  if ((mode & OWNER_ALL) !== OWNER_ALL) await chmod(folder, (mode & 0o777) | OWNER_ALL);
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    if (entry.isDirectory()) await makeDeletable(join(folder, entry.name));
  }
}

/** Removes the area and `.canopy` when nothing else is in them. */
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
    await rmdir(join(checkout, CANOPY_FOLDER));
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
