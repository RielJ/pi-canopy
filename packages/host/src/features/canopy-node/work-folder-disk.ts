/**
 * The host's disk and git for the folders canopy keeps in a checkout. The rules are in
 * `@pi-canopy/shared/work-folders/work-folders`; core has its own copy of these operations.
 */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import {
  type EnsuredFolder,
  ensureWorkFolder as ensureOn,
  type WorkFolder,
  type WorkFolderDisk,
} from "@pi-canopy/shared/work-folders/work-folders";

const run = promisify(execFile);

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
    const env: NodeJS.ProcessEnv = { ...process.env, LC_ALL: "C" };
    for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete env[name];
    try {
      const { stdout } = await run(
        "git",
        ["-c", "core.fsmonitor=false", "ls-files", "-z", "--", path],
        { cwd: checkout, env, timeout: 30_000 },
      );
      return { kind: "ok", stdout };
    } catch (error) {
      return { kind: "failed", message: error instanceof Error ? error.message : String(error) };
    }
  },
};

export const ensureWorkFolder = (
  folder: WorkFolder,
  options: { readonly create: boolean },
): Promise<EnsuredFolder> => ensureOn(disk, folder, options);
