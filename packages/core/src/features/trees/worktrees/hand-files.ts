/**
 * Files that go along with `hand_over` and `reply`. Core copies them into the tree's shared folder,
 * where every node of the tree may read, in a new read-only folder each time: what a node was given
 * never changes, and it outlives the worktree it came from.
 *
 * Core reads the files itself, so a node could use this to get around its guard. Only files that it
 * may read without asking are taken: those in the folder it works in and in the shared folder. The
 * check is on the real path, so a link leads nowhere else. Secret files, canopy's own and git's own
 * (a remote's URL can hold a token) are refused.
 */
import { randomUUID } from "node:crypto";
import { chmod, constants, copyFile, mkdir, realpath, rm, stat } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { ThreadId } from "@pi-canopy/shared/keys";
import { workFolderPath } from "@pi-canopy/shared/work-folders/work-folders";
import { isSecretPath } from "@/features/files/secret-files";
import { err, ok, type Result } from "@/features/harness/port/result";
import type { ThreadRecords } from "../records/thread-records";
import type { NodeFolders } from "../sessions/node-folders";
import { treeShared } from "./scratch-folder";
import { ensureWorkFolder } from "./work-folder-disk";

const TOTAL_MB_MAX = 200;

/** `text` with the paths of the copies below it. */
export const withFiles = (text: string, copies: readonly string[]): string =>
  copies.length === 0
    ? text
    : [
        ...(text === "" ? [] : [text]),
        `Files, copied for you (read-only):\n\n${copies.map((path) => `- \`${path}\``).join("\n")}`,
      ].join("\n\n");

/** Copies `files` for another node and gives the paths of the copies. */
export type HandFiles = (args: {
  readonly from: ThreadId;
  readonly files: readonly string[];
}) => Promise<Result<readonly string[], string>>;

const isInside = (folder: string, path: string): boolean => {
  const rel = relative(folder, path);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
};

const realOrNone = (path: string): Promise<string | undefined> =>
  realpath(path).catch(() => undefined);

export function createHandFiles({
  records,
  folders,
  protectedPaths,
}: {
  readonly records: Pick<ThreadRecords, "getThread" | "getTree">;
  readonly folders: Pick<NodeFolders, "recordedFolderOf">;
  /** Canopy's own folders and credentials, which no node may touch. */
  readonly protectedPaths: readonly string[];
}): HandFiles {
  return async ({ from, files }) => {
    if (files.length === 0) return ok([]);
    const thread = records.getThread(from);
    const tree = thread === undefined ? undefined : records.getTree(thread.treeId);
    if (thread === undefined || tree === undefined) return err("This node has no record.");
    const folder = folders.recordedFolderOf(thread, tree.repo);
    const place = { ...treeShared(tree.repo.path, tree.id), area: "shared" } as const;
    const [roots, refused] = await Promise.all([
      Promise.all([folder, workFolderPath(place)].map(realOrNone)),
      Promise.all(protectedPaths.map(realOrNone)),
    ]);
    /** A protected folder that holds `root`, a worktree in canopy's data, does not close it. */
    const mayTake = (root: string | undefined, real: string): boolean =>
      root !== undefined &&
      isInside(root, real) &&
      !refused.some(
        (path) =>
          path !== undefined &&
          (real === path || isInside(path, real)) &&
          root !== path &&
          !isInside(path, root),
      );

    const sources = new Map<string, string>();
    let bytes = 0;
    for (const file of files) {
      const real = await realOrNone(resolve(folder, file));
      if (real === undefined) return err(`There is no file ${file}. Nothing was sent.`);
      if (!roots.some((root) => mayTake(root, real))) {
        return err(
          `${file} is protected, or outside the folder you work in and the shared folder. ` +
            "Nothing was sent.",
        );
      }
      // `auth.json` is where pi keeps the user's credentials.
      if ([file, real].some((path) => isSecretPath(path) || basename(path) === "auth.json")) {
        return err(`${file} is a secret file, and those are not copied. Nothing was sent.`);
      }
      if (real.split(sep).some((part) => part.toLowerCase() === ".git")) {
        return err(
          `${file} is one of git's own files, and those are not copied. Nothing was sent.`,
        );
      }
      const found = await stat(real);
      if (!found.isFile()) return err(`${file} is not a file. Nothing was sent.`);
      const name = basename(file);
      if (sources.has(name)) {
        return err(`Two of the files are named ${name}: rename one. Nothing was sent.`);
      }
      sources.set(name, real);
      bytes += found.size;
    }
    if (bytes > TOTAL_MB_MAX * 1024 * 1024) {
      return err(`The files are more than ${TOTAL_MB_MAX} MB together. Nothing was sent.`);
    }

    const shared = await ensureWorkFolder(place, { create: true });
    if (shared.kind !== "ready") {
      const why = shared.kind === "failed" ? shared.message : "It does not exist.";
      return err(`Canopy cannot use the shared folder: ${why} Nothing was sent.`);
    }
    const target = join(shared.path, `handed-over-${randomUUID().slice(0, 8)}`);
    try {
      // Fails when it exists, so an earlier copy is never written over.
      await mkdir(target);
    } catch (error) {
      return err(`Canopy could not copy the files: ${String(error)}. Nothing was sent.`);
    }
    try {
      const copies: string[] = [];
      for (const [name, source] of sources) {
        const copy = join(target, name);
        await copyFile(source, copy, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
        await chmod(copy, 0o444);
        copies.push(copy);
      }
      await chmod(target, 0o555);
      return ok(copies);
    } catch (error) {
      await rm(target, { recursive: true, force: true });
      return err(`Canopy could not copy the files: ${String(error)}. Nothing was sent.`);
    }
  };
}
