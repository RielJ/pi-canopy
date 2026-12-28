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
import { access, lstat, mkdir, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isSecretPath } from "@/features/files/secret-files";
import { describeFailure, runGit } from "@/lib/git/run-git";
import { createKeyedLock } from "@/lib/keyed-lock";

/** The index of a worktree nobody recorded for this long is deleted; the next snapshot remakes it. */
const INDEX_IDLE_MS = 30 * 24 * 60 * 60 * 1000;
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
  /** The private repository of the project `folder` is in. It also reads the project's objects. */
  gitDirOf(folder: string): Promise<string>;
  /** Records `folder`, a worktree's top folder, and keeps the tree under `ref`. */
  snapshot(args: { readonly folder: string; readonly ref: string }): Promise<TreeSnapshot>;
  /**
   * Deletes the refs `isExpired` names in every project's repository, then what only they kept.
   * Returns how many.
   */
  deleteRefs(isExpired: (ref: string) => boolean): Promise<number>;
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

/** The changed paths `ls-files -t -z` lists, each after a tag: `?` is untracked. */
function changesIn(output: string): { readonly path: string; readonly isUntracked: boolean }[] {
  const entries = output.split("\0").filter((entry) => entry !== "");
  return entries.map((entry) => ({ path: entry.slice(2), isUntracked: entry.startsWith("?") }));
}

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
  /** By folder. */
  const shadows = new Map<string, Promise<Shadow>>();
  /** By index, while it holds exactly what `head` has: the next snapshot can use it as it is. */
  const clean = new Map<string, TreeSnapshot>();
  /** Indexes that know the file times, so git reads only the files that changed. */
  const refreshed = new Set<string>();

  function shadowOf(folder: string): Promise<Shadow> {
    const known = shadows.get(folder);
    if (known !== undefined) return known;
    const opened = openShadow(folder);
    shadows.set(folder, opened);
    opened.catch(() => shadows.delete(folder));
    return opened;
  }

  async function openShadow(folder: string): Promise<Shadow> {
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
    gitDirOf: async (folder) => (await shadowOf(folder)).gitDir,
    async snapshot({ folder, ref }) {
      const { gitDir, excludes } = await shadowOf(folder);
      const index = join(gitDir, `index-${hash(folder)}`);
      const env = { GIT_DIR: gitDir, GIT_WORK_TREE: folder, GIT_INDEX_FILE: index };
      const inShadow = (args: readonly string[], stdin?: string): Promise<string> =>
        git({ cwd: folder, args, env, ...(stdin === undefined ? {} : { stdin }) });
      return lock(index, async () => {
        const head = (await git({ cwd: folder, args: ["rev-parse", "HEAD"] })).trim();
        const last = clean.get(index);
        clean.delete(index);
        if (last?.head !== head) {
          // Keeps what the index knows of unchanged files, so git does not read them again. `-m`
          // would too, but it fails on a file that changed again since the last snapshot.
          await inShadow(["read-tree", "--reset", head]);
        }
        if (!refreshed.has(index)) {
          // Exits with 1 when a file changed, which the list below finds.
          await runGit({ cwd: folder, args: ["update-index", "-q", "--refresh"], env });
          refreshed.add(index);
        }
        const list = ["ls-files", "-t", "--modified", "--others", "--exclude-standard"];
        const changes = changesIn(await inShadow([...list, ...excludes, "-z"]));
        const wanted = await Promise.all(
          changes.map(({ path, isUntracked }) =>
            isUntracked ? isWanted(folder, path) : !isSecretPath(path),
          ),
        );
        // A deleted file is listed twice.
        const paths = [...new Set(changes.filter((_, at) => wanted[at]).map(({ path }) => path))];
        if (paths.length > 0) {
          const update = ["update-index", "--add", "--remove", "--replace", "-z", "--stdin"];
          await inShadow(update, paths.map((path) => `${path}\0`).join(""));
        }
        const isClean = paths.length === 0;
        const tree =
          isClean && last?.head === head ? last.tree : (await inShadow(["write-tree"])).trim();
        await inShadow(["update-ref", ref, tree]);
        if (isClean) clean.set(index, { tree, head });
        return { tree, head };
      });
    },
    async deleteRefs(isExpired) {
      const root = join(dataDir, "snapshots");
      const repos = await readdir(root).catch(() => []);
      let deleted = 0;
      for (const cwd of repos.map((name) => join(root, name))) {
        const list = ["for-each-ref", "--format=%(refname)", "refs/canopy/"];
        const refs = (await git({ cwd, args: list })).split("\n").filter((ref) => ref !== "");
        const expired = refs.filter(isExpired);
        if (expired.length > 0) {
          const stdin = expired.map((ref) => `delete ${ref}\n`).join("");
          await git({ cwd, args: ["update-ref", "--stdin"], stdin });
          deleted += expired.length;
        }
        // A day: a snapshot being taken has objects no ref holds yet.
        const gc = ["gc", "--quiet", "--prune=1.day.ago"];
        const isAuto = expired.length === 0 ? ["--auto", "--no-detach"] : [];
        await git({ cwd, args: [...gc, ...isAuto] });
        for (const name of await readdir(cwd)) {
          if (!name.startsWith("index-") || name.endsWith(".lock")) continue;
          const index = join(cwd, name);
          await lock(index, async () => {
            const { mtimeMs } = await stat(index);
            if (Date.now() - mtimeMs <= INDEX_IDLE_MS) return;
            clean.delete(index);
            refreshed.delete(index);
            await rm(index, { force: true });
          });
        }
      }
      return deleted;
    },
  };
}
