/**
 * Core's disk and git for the folders canopy keeps in a checkout. The rules are in
 * `@pi-canopy/shared/work-folders/work-folders`; the host has its own copy of these operations.
 */
import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import {
  type EnsuredFolder,
  ensureWorkFolder as ensureOn,
  ownArea as ownAreaOn,
  type WorkFolder,
  type WorkFolderDisk,
} from "@pi-canopy/shared/work-folders/work-folders";
import { describeFailure, runGit } from "@/lib/git/run-git";

const hasCode = (error: unknown, code: string): boolean =>
  error instanceof Error && "code" in error && error.code === code;

const disk: WorkFolderDisk = {
  async entryAt(path) {
    try {
      const found = await lstat(path);
      if (found.isDirectory()) return "folder";
      return found.isFile() ? "file" : "other";
    } catch (error) {
      if (hasCode(error, "ENOENT") || hasCode(error, "ENOTDIR")) return "none";
      throw error;
    }
  },
  readText: (path) => readFile(path, "utf8"),
  async makeFolder(path) {
    try {
      await mkdir(path);
      return "made";
    } catch (error) {
      if (hasCode(error, "EEXIST")) return "exists";
      throw error;
    }
  },
  async replaceFile(path, text) {
    const draft = `${path}.${randomUUID()}`;
    try {
      await writeFile(draft, text, { flag: "wx" });
      await rename(draft, path);
    } catch (error) {
      await rm(draft, { force: true });
      throw error;
    }
  },
  async listTracked(checkout, path) {
    const args = ["ls-files", "-z", "--", path];
    const listed = await runGit({ cwd: checkout, args, env: { LC_ALL: "C" } });
    if (listed.kind === "ok") return listed;
    return { kind: "failed", message: describeFailure(args, listed) };
  },
};

export const { entryAt } = disk;

export const ensureWorkFolder = (
  folder: WorkFolder,
  options: { readonly create: boolean },
): Promise<EnsuredFolder> => ensureOn(disk, folder, options);

/** The path of an area that is there and canopy's own. */
export const ownArea = (area: Pick<WorkFolder, "checkout" | "area">): Promise<string | undefined> =>
  ownAreaOn(disk, area);
