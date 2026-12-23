/**
 * Snapshots of a worktree as git trees, in a private repository of canopy (pi-kit SN-2, SN-3).
 *
 * Each project repository gets one bare repository under `<dataDir>/snapshots`. It borrows the
 * project's objects through `objects/info/alternates` and has an index of its own per worktree, so
 * nothing is written to the project's `.git`. A ref per snapshot keeps its tree.
 *
 * A snapshot holds what `HEAD` has plus every change in the folder, except ignored files, dependency
 * folders, secret files, and untracked files over `MAX_UNTRACKED_BYTES`. A secret file that is
 * committed stays in the tree as committed.
 */
import { createHash } from "node:crypto";
import { access, lstat, mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isSecretPath } from "@/features/files/secret-files";
import { describeFailure, runGit } from "@/lib/git/run-git";
import { createKeyedLock } from "@/lib/keyed-lock";

const MAX_UNTRACKED_BYTES = 5 * 1024 * 1024;
/** Skipped when nothing ignores them. `dist` or `build` can be source, so `.gitignore` decides. */
const DEPENDENCY_FOLDERS: ReadonlySet<string> = new Set(["node_modules", ".venv", "__pycache__"]);
/** What the project says about line endings; without it every file can look changed. */
const LINE_ENDING_KEYS = ["core.autocrlf", "core.eol"];

export type TreeSnapshot = {
  readonly tree: string;
  /** The commit the folder was at. */
  readonly head: string;
};

export interface ShadowRepo {
  /** Records `folder`, a worktree's top folder, and keeps the tree under `ref`. */
  snapshot(args: { readonly folder: string; readonly ref: string }): Promise<TreeSnapshot>;
}

type Shadow = { readonly gitDir: string; readonly excludes: readonly string[] };

const hash = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 16);

const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  );

async function git(call: Parameters<typeof runGit>[0]): Promise<string> {
  const result = await runGit(call);
  if (result.kind !== "ok") throw new Error(describeFailure(call.args, result));
  return result.stdout;
}

const pathsIn = (output: string): string[] => output.split("\0").filter((path) => path !== "");

/** Whether an untracked path belongs in a snapshot. */
async function isWanted(folder: string, path: string): Promise<boolean> {
  // A trailing slash is a repository inside the folder.
  if (path.endsWith("/") || isSecretPath(path)) return false;
  if (path.split("/").some((part) => DEPENDENCY_FOLDERS.has(part))) return false;
  const stats = await lstat(join(folder, path)).catch(() => undefined);
  return stats !== undefined && stats.size <= MAX_UNTRACKED_BYTES;
}

export function createShadowRepo({ dataDir }: { readonly dataDir: string }): ShadowRepo {
  const lock = createKeyedLock();

  async function shadowOf(folder: string): Promise<Shadow> {
    const common = await git({
      cwd: folder,
      args: ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    });
    const project = await realpath(common.trim());
    const gitDir = join(dataDir, "snapshots", hash(project));
    const alternates = join(gitDir, "objects", "info", "alternates");
    await lock(gitDir, async () => {
      if (await exists(alternates)) return;
      const format = await git({ cwd: folder, args: ["rev-parse", "--show-object-format"] });
      await mkdir(gitDir, { recursive: true });
      const init = ["init", "--quiet", "--bare", `--object-format=${format.trim()}`, "."];
      await git({ cwd: gitDir, args: init });
      for (const key of LINE_ENDING_KEYS) {
        const value = await runGit({ cwd: folder, args: ["config", "--get", key] });
        if (value.kind === "ok") {
          await git({ cwd: gitDir, args: ["config", key, value.stdout.trim()] });
        }
      }
      // Last: it marks the repository as complete.
      await writeFile(alternates, `${join(project, "objects")}\n`);
    });
    const exclude = join(project, "info", "exclude");
    return { gitDir, excludes: (await exists(exclude)) ? [`--exclude-from=${exclude}`] : [] };
  }

  return {
    async snapshot({ folder, ref }) {
      const { gitDir, excludes } = await shadowOf(folder);
      const index = join(gitDir, `index-${hash(folder)}`);
      const env = { GIT_DIR: gitDir, GIT_WORK_TREE: folder, GIT_INDEX_FILE: index };
      const inShadow = (args: readonly string[], stdin?: string): Promise<string> =>
        git({ cwd: folder, args, env, ...(stdin === undefined ? {} : { stdin }) });
      return lock(index, async () => {
        const head = (await git({ cwd: folder, args: ["rev-parse", "HEAD"] })).trim();
        // `-m` keeps what the index knows of unchanged files, so git does not read them again.
        await inShadow(["read-tree", "-m", head]);
        const changed = pathsIn(await inShadow(["ls-files", "--modified", "-z"])).filter(
          (path) => !isSecretPath(path),
        );
        const untracked = pathsIn(
          await inShadow(["ls-files", "--others", "--exclude-standard", ...excludes, "-z"]),
        );
        const wanted = await Promise.all(untracked.map((path) => isWanted(folder, path)));
        const paths = [...changed, ...untracked.filter((_, at) => wanted[at])];
        if (paths.length > 0) {
          const update = ["update-index", "--add", "--remove", "--replace", "-z", "--stdin"];
          await inShadow(update, paths.map((path) => `${path}\0`).join(""));
        }
        const tree = (await inShadow(["write-tree"])).trim();
        await inShadow(["update-ref", ref, tree]);
        return { tree, head };
      });
    },
  };
}
